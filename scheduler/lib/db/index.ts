import { Prisma } from "@prisma/client";

import { lockUserForQuota } from "@/lib/billing/subscriptions";
import { hasFeature } from "@/lib/features";
import { serverMessage } from "@/lib/i18n/server";
import { normalizeLinkUtm } from "@/lib/link-utm/schema";
import { personalPostScope } from "@/lib/native-posts/personal";
import { analyticsPlatforms } from "@/lib/post-analytics/platform-access";
import { prisma } from "@/lib/prisma";
import { ConflictError } from "@/lib/utils/errors";
import { assertStorageAvailable, queueStorageDeletion } from "@/lib/utils/storage-lifecycle";
import { youtubeUnsupported } from "@/lib/youtube/api-access";
import {
  type PostAnalyticsBadge,
  type AccountOptionsMap,
  type AccountOverridesMap,
  type AccountResultsMap,
  type SocialPost,
  type ThreadSegment,
  type ThreadSegmentResult,
} from "@/types";

type PostWriteClient = Prisma.TransactionClient;
type PostSnapshot = SocialPost & { updatedAt: Date };

export interface PaginationOptions {
  page?: number;
  limit?: number;
  /** BIGBANG: restrict to one category id, or "none" for uncategorized posts. */
  category?: PostCategoryFilter;
}

export interface PaginatedResult<T> {
  data: T[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasNextPage: boolean;
    hasPreviousPage: boolean;
  };
}

// Category and per-account schedule rows travel with every mapped post.
const POST_SCHEDULING_INCLUDE = {
  category: { select: { id: true, name: true, color: true, paused: true } },
  accountSchedules: { select: { accountId: true, scheduledFor: true }, orderBy: { scheduledFor: "asc" } },
} as const;

/** `category` list filter: a category id, or "none" for uncategorized posts. */
export type PostCategoryFilter = string | "none";

function categoryWhere(category?: PostCategoryFilter): Prisma.PostWhereInput {
  if (!category) return {};
  return { categoryId: category === "none" ? null : category };
}

const POST_ANALYTICS_BADGE_SELECT = {
  views: true,
  likes: true,
  comments: true,
  shares: true,
  engagements: true,
  status: true,
  fetchedAt: true,
} as const;

/** Compact cross-account totals shown next to published posts in lists. */
function summarizeAnalyticsBadge(
  rows: Array<{
    views: number | null;
    likes: number | null;
    comments: number | null;
    shares: number | null;
    engagements: number | null;
    status: string;
    fetchedAt: Date | null;
  }>,
): PostAnalyticsBadge | null {
  if (rows.length === 0) return null;
  const sum = (key: "views" | "likes" | "comments" | "shares" | "engagements") => {
    const values = rows.map((row) => row[key]).filter((value): value is number => typeof value === "number");
    return values.length > 0 ? values.reduce((total, value) => total + value, 0) : null;
  };
  const fetched = rows.map((row) => row.fetchedAt?.getTime() ?? 0).filter(Boolean);
  return {
    views: sum("views"),
    likes: sum("likes"),
    comments: sum("comments"),
    shares: sum("shares"),
    engagements: sum("engagements"),
    updatedAt: fetched.length > 0 ? new Date(Math.max(...fetched)).toISOString() : null,
    hasData: rows.some((row) => row.fetchedAt !== null && row.status !== "unsupported"),
  };
}

export class PostsModel {
  private userId: string;

  constructor(
    userId: string,
    private readonly listFilter: Prisma.PostWhereInput = {},
  ) {
    this.userId = userId;
  }

  async getPostCounts(options: { category?: PostCategoryFilter } = {}) {
    const listFilter = { ...this.listFilter, ...categoryWhere(options.category) };
    const [drafts, scheduled, past, failed, failedLatest] = await Promise.all([
      prisma.post.count({
        where: { ...listFilter, userId: this.userId, workspaceReviewId: null, status: "draft" },
      }),
      prisma.post.count({
        where: { ...listFilter, userId: this.userId, workspaceReviewId: null, status: "scheduled" },
      }),
      prisma.post.count({
        where: {
          ...listFilter,
          AND: [personalPostScope],
          userId: this.userId,
          workspaceReviewId: null,
          status: "published",
        },
      }),
      prisma.post.count({
        where: { ...listFilter, userId: this.userId, workspaceReviewId: null, status: "failed" },
      }),
      prisma.post.aggregate({
        _max: { updatedAt: true },
        where: { ...listFilter, userId: this.userId, workspaceReviewId: null, status: "failed" },
      }),
    ]);

    return {
      counts: {
        drafts,
        failed,
        past,
        scheduled,
      },
      latestFailedAt: failedLatest._max.updatedAt?.toISOString() ?? null,
    };
  }

  async getScheduledPosts(options: PaginationOptions = {}): Promise<PaginatedResult<PostSnapshot>> {
    const { page = 1, limit = 25, category } = options;
    const skip = (page - 1) * limit;
    const where = {
      ...this.listFilter,
      ...categoryWhere(category),
      userId: this.userId,
      workspaceReviewId: null,
      status: "scheduled",
    };

    const [posts, total] = await Promise.all([
      prisma.post.findMany({
        where,
        include: {
          media: true,
          accounts: true,
          ...POST_SCHEDULING_INCLUDE,
        },
        orderBy: [{ scheduledFor: { sort: "asc", nulls: "last" } }, { id: "asc" }],
        skip,
        take: limit,
      }),
      prisma.post.count({ where }),
    ]);

    const totalPages = Math.ceil(total / limit);

    return {
      data: posts.map((post) => this.mapPostToSocialPost(post)),
      pagination: {
        page,
        limit,
        total,
        totalPages,
        hasNextPage: page < totalPages,
        hasPreviousPage: page > 1,
      },
    };
  }

  // Non-draft posts scheduled inside [start, end), used by the dashboard
  // calendar. Not paginated: the range is capped by the API route and a
  // month of posts is small.
  //
  // A staggered post (per-account times) appears when its dispatcher pointer or
  // any of its per-account rows falls inside the range.
  async getPostsBetween(
    start: Date,
    end: Date,
    options: { category?: PostCategoryFilter } = {},
  ): Promise<PostSnapshot[]> {
    const posts = await prisma.post.findMany({
      where: this.betweenWhere(start, end, options),
      include: {
        media: true,
        accounts: true,
        ...POST_SCHEDULING_INCLUDE,
      },
      orderBy: {
        scheduledFor: "asc",
      },
    });

    return posts.map((post) => this.mapPostToSocialPost(post));
  }

  /** How many posts {@link getPostsBetween} would return. */
  async countPostsBetween(start: Date, end: Date, options: { category?: PostCategoryFilter } = {}): Promise<number> {
    return prisma.post.count({ where: this.betweenWhere(start, end, options) });
  }

  private betweenWhere(start: Date, end: Date, options: { category?: PostCategoryFilter }): Prisma.PostWhereInput {
    const range = { gte: start, lt: end };
    return {
      ...this.listFilter,
      ...categoryWhere(options.category),
      userId: this.userId,
      workspaceReviewId: null,
      status: { not: "draft" },
      AND: [personalPostScope],
      OR: [{ scheduledFor: range }, { publishedAt: range }, { accountSchedules: { some: { scheduledFor: range } } }],
    };
  }

  async getDraftPosts(options: PaginationOptions = {}): Promise<PaginatedResult<PostSnapshot>> {
    const { page = 1, limit = 25, category } = options;
    const skip = (page - 1) * limit;

    const where = {
      ...this.listFilter,
      ...categoryWhere(category),
      userId: this.userId,
      workspaceReviewId: null,
      status: "draft",
    };

    const [posts, total] = await Promise.all([
      prisma.post.findMany({
        where,
        include: {
          media: true,
          accounts: true,
          ...POST_SCHEDULING_INCLUDE,
        },
        orderBy: {
          updatedAt: "desc",
        },
        skip,
        take: limit,
      }),
      prisma.post.count({ where }),
    ]);

    const totalPages = Math.ceil(total / limit);

    return {
      data: posts.map((post) => this.mapPostToSocialPost(post)),
      pagination: {
        page,
        limit,
        total,
        totalPages,
        hasNextPage: page < totalPages,
        hasPreviousPage: page > 1,
      },
    };
  }

  async getPastPosts(options: PaginationOptions = {}, web = false): Promise<PaginatedResult<PostSnapshot>> {
    return this.getPublishedPosts(options, web);
  }

  async getPublishedPosts(
    options: PaginationOptions = {},
    web = false,
    nativeScope?: { workspaceId: string | null; platforms: string[] },
  ): Promise<PaginatedResult<PostSnapshot>> {
    const { page = 1, limit = 25, category } = options;
    const skip = (page - 1) * limit;

    const analyticsEnabled = await hasFeature(this.userId, "POST_ANALYTICS");
    const platforms = analyticsEnabled ? await analyticsPlatforms(this.userId, this.userId, web) : undefined;
    const where = {
      ...this.listFilter,
      ...categoryWhere(category),
      userId: this.userId,
      workspaceReviewId: null,
      ...(nativeScope
        ? {
            importedNativeAccount: {
              workspaceId: nativeScope.workspaceId,
              platform: { in: nativeScope.platforms },
              userId: this.userId,
            },
          }
        : personalPostScope),
      status: "published",
    };

    const [posts, total] = await Promise.all([
      prisma.post.findMany({
        where,
        include: {
          media: true,
          accounts: true,
          ...POST_SCHEDULING_INCLUDE,
          analytics: analyticsEnabled && {
            where: { platform: { in: platforms } },
            select: POST_ANALYTICS_BADGE_SELECT,
          },
        },
        orderBy: [
          {
            publishedAt: { sort: "desc", nulls: "last" },
          },
          { scheduledFor: { sort: "desc", nulls: "last" } },
          { createdAt: "desc" },
          { id: "desc" },
        ],
        skip,
        take: limit,
      }),
      prisma.post.count({ where }),
    ]);

    const totalPages = Math.ceil(total / limit);

    return {
      data: posts.map((post) => ({
        ...this.mapPostToSocialPost(post),
        ...(analyticsEnabled ? { analytics: summarizeAnalyticsBadge(post.analytics) } : {}),
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages,
        hasNextPage: page < totalPages,
        hasPreviousPage: page > 1,
      },
    };
  }

  async getFailedPosts(options: PaginationOptions = {}): Promise<PaginatedResult<PostSnapshot>> {
    const { page = 1, limit = 25, category } = options;
    const skip = (page - 1) * limit;

    const where = {
      ...this.listFilter,
      ...categoryWhere(category),
      userId: this.userId,
      workspaceReviewId: null,
      status: "failed",
    };

    const [posts, total] = await Promise.all([
      prisma.post.findMany({
        where,
        include: {
          media: true,
          accounts: true,
          ...POST_SCHEDULING_INCLUDE,
        },
        orderBy: [{ scheduledFor: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }, { id: "desc" }],
        skip,
        take: limit,
      }),
      prisma.post.count({ where }),
    ]);

    const totalPages = Math.ceil(total / limit);

    return {
      data: posts.map((post) => this.mapPostToSocialPost(post)),
      pagination: {
        page,
        limit,
        total,
        totalPages,
        hasNextPage: page < totalPages,
        hasPreviousPage: page > 1,
      },
    };
  }

  async createPost(
    postData: Omit<SocialPost, "id" | "createdAt"> & {
      workspaceId?: string;
      workspaceReviewId?: string;
      recycledFromId?: string;
    },
    userId: string,
    client: PostWriteClient = prisma,
  ): Promise<PostSnapshot> {
    if (client === prisma) return prisma.$transaction((tx) => this.createPost(postData, userId, tx));
    await lockUserForQuota(client, userId);
    await assertStorageAvailable(client, userId, postData);
    const post = await client.post.create({
      data: {
        userId,
        workspaceReviewId: postData.workspaceReviewId,
        recycledFromId: postData.recycledFromId,
        repeatRule: postData.repeatRule ?? undefined,
        message: postData.message,
        scheduledFor: postData.scheduledFor,
        status: postData.status,
        idempotencyKey: postData.idempotencyKey ?? undefined,
        publishedAt: postData.publishedAt,
        accountOptions: (postData.accountOptions as object) || undefined,
        accountOverrides: (postData.accountOverrides as object) || undefined,
        repostEnabled: postData.repostEnabled ?? false,
        repostDelayHours: postData.repostDelayHours ?? 12,
        repostDueAt: postData.repostDueAt,
        repostStatus: postData.repostStatus ?? "not_applicable",
        firstCommentEnabled: postData.firstCommentEnabled ?? false,
        firstCommentText: postData.firstCommentText ?? null,
        firstCommentDelayMinutes: postData.firstCommentDelayMinutes ?? 0,
        firstCommentDueAt: postData.firstCommentDueAt ?? null,
        firstCommentStatus: postData.firstCommentStatus ?? "not_applicable",
        thread: postData.thread ? (postData.thread as unknown as object) : undefined,
        quotePostId: postData.quotePostId ?? undefined,
        categoryId: postData.categoryId ?? undefined,
        ...(postData.accountSchedules?.length
          ? {
              accountSchedules: {
                create: postData.accountSchedules.map((row) => ({
                  accountId: row.accountId,
                  scheduledFor: row.scheduledFor,
                })),
              },
            }
          : {}),
        linkUtm: postData.utm ?? undefined,
        accounts: {
          connect: postData.accountIds.map((id) => ({ id, userId, workspaceId: postData.workspaceId ?? null })),
        },
        media: {
          create: postData.media.map((m) => ({
            url: m.url,
            thumbnailUrl: m.thumbnailUrl,
            altText: m.type === "image" ? m.altText : undefined,
            title: m.type === "document" ? m.title : undefined,
            type: m.type,
            filename: m.filename,
            size: m.size,
            durationSec: m.durationSec,
          })),
        },
      },
      include: {
        media: true,
        accounts: true,
        ...POST_SCHEDULING_INCLUDE,
      },
    });

    return this.mapPostToSocialPost(post as Parameters<typeof this.mapPostToSocialPost>[0]);
  }

  async updatePost(
    id: string,
    updates: Partial<SocialPost> & { tiktokRetryApproved?: boolean },
    expected?: Pick<PostSnapshot, "status" | "updatedAt">,
    client: PostWriteClient = prisma,
  ): Promise<PostSnapshot> {
    if (client === prisma) return prisma.$transaction((tx) => this.updatePost(id, updates, expected, tx));
    await lockUserForQuota(client, this.userId);
    await assertStorageAvailable(client, this.userId, updates);
    // Queue the full old content, including JSON-held overrides. Collection
    // rechecks reachability, so unchanged/shared objects remain available.
    if (
      [updates.media, updates.thread, updates.accountOptions, updates.accountOverrides].some(
        (value) => value !== undefined,
      )
    ) {
      const previous = await client.post.findFirst({ where: { id, userId: this.userId }, include: { media: true } });
      await queueStorageDeletion(client, previous?.storageOwnerId ?? this.userId, previous);
    }
    const updateData: {
      message?: string;
      scheduledFor?: Date | null;
      status?: string;
      errorMessage?: string | null;
      errorDetails?: unknown | null;
      publishedAt?: Date | null;
      accountOptions?: unknown | null;
      accountOverrides?: unknown | null;
      repostEnabled?: boolean;
      repostDelayHours?: number;
      repostDueAt?: Date | null;
      repostStatus?: string;
      repostedAt?: Date | null;
      repostResults?: unknown | null;
      repostErrorMessage?: string | null;
      repostErrorDetails?: unknown | null;
      firstCommentEnabled?: boolean;
      firstCommentText?: string | null;
      firstCommentDelayMinutes?: number;
      firstCommentDueAt?: Date | null;
      firstCommentStatus?: string;
      firstCommentedAt?: Date | null;
      firstCommentResults?: unknown | null;
      firstCommentErrorMessage?: string | null;
      firstCommentErrorDetails?: unknown | null;
      thread?: unknown | null;
      threadResults?: unknown | null;
      accountResults?: unknown | null;
      quotePost?: Prisma.PostUpdateInput["quotePost"];
      category?: Prisma.PostUpdateInput["category"];
      accountSchedules?: {
        deleteMany: Record<string, never>;
        create?: Array<{ accountId: string; scheduledFor: Date }>;
      };
      repeatRule?: Prisma.InputJsonValue | typeof Prisma.DbNull;
      linkUtm?: Prisma.InputJsonValue | typeof Prisma.DbNull;
      accounts?: { set: Array<{ id: string }> };
      media?: { deleteMany: Record<string, never>; create: Array<Record<string, unknown>> };
      tiktokPaused: boolean;
      tiktokRetryApproved: boolean;
    } = {
      // Re-evaluate edited posts at dispatch; an old pause must not strand a
      // post whose accounts or content changed. Timing-only recovery can set
      // approval explicitly below.
      tiktokPaused: false,
      tiktokRetryApproved: false,
    };

    if (updates.message !== undefined) updateData.message = updates.message;
    if (updates.tiktokRetryApproved !== undefined) updateData.tiktokRetryApproved = updates.tiktokRetryApproved;
    if (updates.scheduledFor !== undefined) updateData.scheduledFor = updates.scheduledFor;
    if (updates.status !== undefined) updateData.status = updates.status;
    if (updates.errorMessage !== undefined) updateData.errorMessage = updates.errorMessage || null;
    if (updates.errorDetails !== undefined) updateData.errorDetails = updates.errorDetails || null;
    if (updates.publishedAt !== undefined) updateData.publishedAt = updates.publishedAt;
    if (updates.accountOptions !== undefined) updateData.accountOptions = updates.accountOptions || null;
    if (updates.accountOverrides !== undefined) updateData.accountOverrides = updates.accountOverrides || null;
    if (updates.repostEnabled !== undefined) updateData.repostEnabled = updates.repostEnabled;
    if (updates.repostDelayHours !== undefined) updateData.repostDelayHours = updates.repostDelayHours;
    if (updates.repostDueAt !== undefined) updateData.repostDueAt = updates.repostDueAt;
    if (updates.repostStatus !== undefined) updateData.repostStatus = updates.repostStatus;
    if (updates.repostedAt !== undefined) updateData.repostedAt = updates.repostedAt;
    if (updates.repostResults !== undefined) updateData.repostResults = updates.repostResults ?? null;
    if (updates.repostErrorMessage !== undefined) updateData.repostErrorMessage = updates.repostErrorMessage || null;
    if (updates.repostErrorDetails !== undefined) updateData.repostErrorDetails = updates.repostErrorDetails || null;
    if (updates.firstCommentEnabled !== undefined) updateData.firstCommentEnabled = updates.firstCommentEnabled;
    if (updates.firstCommentText !== undefined) updateData.firstCommentText = updates.firstCommentText ?? null;
    if (updates.firstCommentDelayMinutes !== undefined)
      updateData.firstCommentDelayMinutes = updates.firstCommentDelayMinutes;
    if (updates.firstCommentDueAt !== undefined) updateData.firstCommentDueAt = updates.firstCommentDueAt;
    if (updates.firstCommentStatus !== undefined) updateData.firstCommentStatus = updates.firstCommentStatus;
    if (updates.firstCommentedAt !== undefined) updateData.firstCommentedAt = updates.firstCommentedAt;
    if (updates.firstCommentResults !== undefined) updateData.firstCommentResults = updates.firstCommentResults ?? null;
    if (updates.firstCommentErrorMessage !== undefined)
      updateData.firstCommentErrorMessage = updates.firstCommentErrorMessage || null;
    if (updates.firstCommentErrorDetails !== undefined)
      updateData.firstCommentErrorDetails = updates.firstCommentErrorDetails || null;
    if (updates.thread !== undefined) updateData.thread = updates.thread ?? null;
    if (updates.threadResults !== undefined) updateData.threadResults = updates.threadResults ?? null;
    if (updates.repeatRule !== undefined) updateData.repeatRule = updates.repeatRule ?? Prisma.DbNull;
    if (updates.accountResults !== undefined) updateData.accountResults = updates.accountResults ?? null;
    if (updates.quotePostId !== undefined) {
      updateData.quotePost = updates.quotePostId ? { connect: { id: updates.quotePostId } } : { disconnect: true };
    }
    if (updates.categoryId !== undefined) {
      updateData.category = updates.categoryId ? { connect: { id: updates.categoryId } } : { disconnect: true };
    }
    // Replaces the per-account times; an empty list makes the post non-staggered.
    if (updates.accountSchedules !== undefined) {
      updateData.accountSchedules = {
        deleteMany: {},
        ...(updates.accountSchedules.length > 0
          ? {
              create: updates.accountSchedules.map((row) => ({
                accountId: row.accountId,
                scheduledFor: row.scheduledFor,
              })),
            }
          : {}),
      };
    }
    if (updates.utm !== undefined) updateData.linkUtm = updates.utm || Prisma.DbNull;

    // Handle account updates
    if (updates.accountIds !== undefined) {
      updateData.accounts = {
        set: updates.accountIds.map((id) => ({ id })),
      };
    }

    // Handle media updates
    if (updates.media !== undefined) {
      // Delete old media and create new ones
      updateData.media = {
        deleteMany: {},
        create: updates.media.map((m) => ({
          url: m.url,
          thumbnailUrl: m.thumbnailUrl,
          altText: m.type === "image" ? m.altText : undefined,
          title: m.type === "document" ? m.title : undefined,
          type: m.type,
          filename: m.filename,
          size: m.size,
          durationSec: m.durationSec,
        })),
      };
    }

    // Delivery workers can record outcomes. All edits to a released workspace
    // payload, including unversioned internal calls, require a new team review.
    const editsReviewedContent =
      expected !== undefined ||
      [
        updates.message,
        updates.scheduledFor,
        updates.media,
        updates.accountIds,
        updates.accountOptions,
        updates.accountOverrides,
        updates.thread,
        updates.quotePostId,
        updates.categoryId,
        updates.accountSchedules,
        updates.repostEnabled,
        updates.repostDelayHours,
        updates.firstCommentEnabled,
        updates.firstCommentText,
        updates.firstCommentDelayMinutes,
      ].some((value) => value !== undefined);
    const post = await client.post
      .update({
        where: { id, userId: this.userId, ...expected, ...(editsReviewedContent ? { workspaceReviewId: null } : {}) },
        data: updateData as Parameters<typeof prisma.post.update>[0]["data"],
        include: {
          media: true,
          accounts: true,
          ...POST_SCHEDULING_INCLUDE,
        },
      })
      .catch((error: unknown) => {
        if (expected && error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
          throw new ConflictError(
            serverMessage("This post changed or started publishing. Reload it before trying again."),
          );
        }
        throw error;
      });

    return this.mapPostToSocialPost(post);
  }

  async getPostById(
    id: string,
    excludeYouTube = false,
    client: Prisma.TransactionClient = prisma,
    nativeScope?: { workspaceId: string | null; platforms: string[] },
  ): Promise<PostSnapshot | null> {
    const post = await client.post.findFirst({
      where: {
        id,
        userId: this.userId,
        workspaceReviewId: null,
        ...(nativeScope
          ? {
              importedNativeAccount: {
                workspaceId: nativeScope.workspaceId,
                platform: { in: nativeScope.platforms },
                userId: this.userId,
              },
            }
          : personalPostScope),
      },
      include: {
        media: true,
        accounts: true,
        analytics: {
          where: { userId: this.userId, account: { workspaceId: null } },
          select: { accountId: true },
        },
        ...POST_SCHEDULING_INCLUDE,
      },
    });

    if (!post) {
      return null;
    }

    const snapshot = this.mapPostToSocialPost(post);
    if (post.status === "published" && !excludeYouTube && post.analytics?.length) {
      snapshot.accountIds = [...new Set([...snapshot.accountIds, ...post.analytics.map((a) => a.accountId)])];
    }
    if (
      excludeYouTube &&
      (post.accounts.some((account) => account.platform === "youtube") ||
        Object.values({ ...snapshot.firstCommentResults, ...snapshot.repostResults, ...snapshot.accountResults }).some(
          (result) => result.platform === "youtube",
        ))
    )
      youtubeUnsupported();
    return snapshot;
  }

  async deletePost(id: string, expectedUpdatedAt?: Date, client: PostWriteClient = prisma): Promise<void> {
    if (client === prisma) return prisma.$transaction((tx) => this.deletePost(id, expectedUpdatedAt, tx));
    await lockUserForQuota(client, this.userId);
    const previous = await client.post.findFirst({ where: { id, userId: this.userId }, include: { media: true } });
    await queueStorageDeletion(client, this.userId, previous);
    if (previous?.workspaceReviewId) {
      const review = await client.teamReview.findUniqueOrThrow({
        where: { id: previous.workspaceReviewId },
        select: { postId: true },
      });
      const user = await client.user.findUniqueOrThrow({ where: { id: this.userId }, select: { name: true } });
      await client.teamEvent.create({
        data: {
          postId: review.postId,
          reviewId: previous.workspaceReviewId,
          actorId: this.userId,
          actorName: user.name,
          kind: "delivery removed",
          body: id,
        },
      });
    }
    await client.post
      .delete({
        where: {
          id,
          userId: this.userId,
          updatedAt: expectedUpdatedAt,
          status: { not: "pending" },
          repostStatus: { not: "pending" },
          firstCommentStatus: { not: "pending" },
        },
      })
      .catch((error: unknown) => {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
          throw new ConflictError(serverMessage("This post changed or is publishing. Reload it before trying again."));
        }
        throw error;
      });
  }

  private mapPostToSocialPost(post: {
    workspaceReviewId?: string | null;
    id: string;
    message: string;
    scheduledFor: Date | null;
    status: string;
    errorMessage: string | null;
    errorDetails: unknown;
    createdAt: Date;
    updatedAt: Date;
    publishedAt: Date | null;
    accountOptions: unknown;
    accountOverrides?: unknown;
    repostEnabled: boolean;
    repostDelayHours: number;
    repostDueAt: Date | null;
    repostStatus: string;
    repostedAt: Date | null;
    repostResults?: unknown;
    repostErrorMessage: string | null;
    repostErrorDetails: unknown;
    firstCommentEnabled?: boolean;
    firstCommentText?: string | null;
    firstCommentDelayMinutes?: number;
    firstCommentDueAt?: Date | null;
    firstCommentStatus?: string;
    firstCommentedAt?: Date | null;
    firstCommentResults?: unknown;
    firstCommentErrorMessage?: string | null;
    firstCommentErrorDetails?: unknown;
    thread?: unknown;
    threadResults?: unknown;
    accountResults?: unknown;
    repeatRule?: unknown;
    quotePostId: string | null;
    categoryId?: string | null;
    category?: { id: string; name: string; color: string } | null;
    accountSchedules?: Array<{ accountId: string; scheduledFor: Date }>;
    linkUtm?: unknown;
    accounts: Array<{ id: string }>;
    media: Array<{
      id: string;
      url: string;
      thumbnailUrl: string | null;
      altText?: string | null;
      title?: string | null;
      type: string;
      filename: string;
      size: number;
      durationSec: number | null;
    }>;
  }): PostSnapshot {
    let errorDetails = (post.errorDetails as Record<string, unknown> | null) ?? undefined;
    if (errorDetails && typeof errorDetails === "object" && !Array.isArray(errorDetails)) {
      errorDetails = { ...errorDetails };
      delete errorDetails.stack;
    }
    const utm = normalizeLinkUtm(post.linkUtm);
    return {
      id: post.id,
      ...(post.workspaceReviewId ? { workspaceReviewId: post.workspaceReviewId } : {}),
      message: post.message,
      ...(post.repeatRule ? { repeatRule: post.repeatRule as SocialPost["repeatRule"] } : {}),
      accountIds: post.accounts.map((a) => a.id),
      media: post.media.map((m) => ({
        id: m.id,
        url: m.url,
        thumbnailUrl: m.thumbnailUrl ?? undefined,
        altText: m.altText ?? undefined,
        title: m.title ?? undefined,
        type: m.type as "image" | "video" | "document",
        filename: m.filename,
        size: m.size,
        durationSec: m.durationSec ?? undefined,
      })),
      scheduledFor: post.scheduledFor ? new Date(post.scheduledFor) : null,
      status: post.status as SocialPost["status"],
      errorMessage: post.errorMessage ?? undefined,
      errorDetails,
      createdAt: new Date(post.createdAt),
      updatedAt: new Date(post.updatedAt),
      publishedAt: post.publishedAt ? new Date(post.publishedAt) : undefined,
      accountOptions: (post.accountOptions as AccountOptionsMap | null) || undefined,
      accountOverrides: (post.accountOverrides as AccountOverridesMap | null) || undefined,
      repostEnabled: post.repostEnabled,
      repostDelayHours: post.repostDelayHours,
      repostDueAt: post.repostDueAt ? new Date(post.repostDueAt) : null,
      repostStatus: post.repostStatus as SocialPost["repostStatus"],
      repostedAt: post.repostedAt ? new Date(post.repostedAt) : null,
      repostResults: (post.repostResults as AccountResultsMap | null) ?? undefined,
      repostErrorMessage: post.repostErrorMessage ?? undefined,
      repostErrorDetails: (post.repostErrorDetails as Record<string, unknown> | null) ?? undefined,
      firstCommentEnabled: post.firstCommentEnabled ?? false,
      firstCommentText: post.firstCommentText ?? null,
      firstCommentDelayMinutes: post.firstCommentDelayMinutes ?? 0,
      firstCommentDueAt: post.firstCommentDueAt ? new Date(post.firstCommentDueAt) : null,
      firstCommentStatus: (post.firstCommentStatus as SocialPost["firstCommentStatus"]) ?? "not_applicable",
      firstCommentedAt: post.firstCommentedAt ? new Date(post.firstCommentedAt) : null,
      firstCommentResults: (post.firstCommentResults as AccountResultsMap | null) ?? undefined,
      firstCommentErrorMessage: post.firstCommentErrorMessage ?? undefined,
      firstCommentErrorDetails: (post.firstCommentErrorDetails as Record<string, unknown> | null) ?? undefined,
      thread: (post.thread as ThreadSegment[] | null) ?? undefined,
      threadResults: (post.threadResults as Record<string, ThreadSegmentResult[]> | null) ?? undefined,
      accountResults: (post.accountResults as AccountResultsMap | null) ?? undefined,
      quotePostId: post.quotePostId,
      // Scheduling extras are omitted unless set, so posts of users who never
      // use categories or per-account times serialize exactly as before.
      ...(post.categoryId ? { categoryId: post.categoryId, category: post.category ?? null } : {}),
      ...(post.accountSchedules?.length
        ? {
            accountSchedules: post.accountSchedules.map((row) => ({
              accountId: row.accountId,
              scheduledFor: new Date(row.scheduledFor),
            })),
          }
        : {}),
      ...(utm ? { utm } : {}),
    };
  }
}
