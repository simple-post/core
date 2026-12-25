import { createHash } from "node:crypto";

import { Prisma, type FeedItem } from "@prisma/client";
import { likeSocialItem, replyToSocialComment } from "@simple-post/sdk";

import { assertActiveSubscription } from "@/lib/billing/subscriptions";
import { storedPlatformNames } from "@/lib/feature-platforms";
import { requireFeed } from "@/lib/features";
import { prisma } from "@/lib/prisma";
import { definitelyFailed, refreshedAccount, safeNativeUrl, socialAccount } from "@/lib/social/activity";
import { hasInboxScopes } from "@/lib/social/permissions";
import { BadRequestError, ConflictError, NotFoundError } from "@/lib/utils/errors";

import { feedContent, type FeedContent } from "./content";
import { FEED_ACTIONS, FEED_PLATFORMS, xPostId, type AddFeedPostInput, type FeedPlatform } from "./schemas";

import type { SocialComment } from "@simple-post/sdk";

const ACTION_TIMEOUT_MS = 90_000;
const DEFAULT_PAGE = 20;
const HISTORY = 20;

function record(value: Prisma.JsonValue | null): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function dedupeKey(input: AddFeedPostInput, nativeId: string | undefined): string {
  if (nativeId) return `${input.platform}:${nativeId}`;
  if (input.url) return `url:${input.url}`;
  if (input.dedupeKey) return `key:${input.dedupeKey}`;
  const digest = createHash("sha256")
    .update(
      JSON.stringify([input.platform, input.author.username, input.author.displayName, input.publishedAt, input.text]),
    )
    .digest("hex");
  return `hash:${digest}`;
}

/** Bluesky needs the post's and the thread root's references to reply. */
function providerData(input: AddFeedPostInput, nativeId: string | undefined) {
  if (input.platform !== "bluesky" || !input.bluesky || !nativeId) return undefined;
  const { cid, rootUri, rootCid } = input.bluesky;
  const root = rootUri && rootCid ? { rootUri, rootCid } : { rootUri: nativeId, rootCid: cid };
  return { ...root, parentUri: nativeId, parentCid: cid };
}

function itemActions(item: Pick<FeedItem, "platform" | "nativeId" | "providerData">) {
  const actions = (FEED_PLATFORMS as readonly string[]).includes(item.platform)
    ? FEED_ACTIONS[item.platform as FeedPlatform]
    : { like: false, reply: false };
  const replyContext = item.platform !== "bluesky" || Boolean(record(item.providerData)?.parentCid);
  return {
    like: actions.like && Boolean(item.nativeId),
    reply: actions.reply && Boolean(item.nativeId) && replyContext,
  };
}

function actionStatus(status: string | null, attemptAt: Date | null) {
  return status === "pending" && attemptAt && Date.now() - attemptAt.getTime() > ACTION_TIMEOUT_MS
    ? "uncertain"
    : status;
}

export function serializeFeedItem(item: FeedItem) {
  return {
    id: item.id,
    platform: item.platform,
    nativeUrl: safeNativeUrl(item.nativeUrl ?? undefined) ?? null,
    publishedAt: item.publishedAt.toISOString(),
    content: item.content as unknown as FeedContent,
    seen: item.seenAt !== null,
    actions: itemActions(item),
    like: {
      liked: item.liked,
      status: actionStatus(item.likeStatus, item.likeAttemptAt),
      error: item.likeError,
    },
    reply: item.replyStatus
      ? {
          status: actionStatus(item.replyStatus, item.replyAttemptAt),
          body: item.replyBody,
          nativeUrl: safeNativeUrl(item.replyNativeUrl ?? undefined) ?? null,
          error: item.replyError,
        }
      : null,
  };
}

export type SerializedFeedItem = ReturnType<typeof serializeFeedItem>;

export function unreadFeedCount(userId: string, external = false) {
  return prisma.feedItem.count({ where: { userId, seenAt: null, ...(external && { platform: { not: "youtube" } }) } });
}

export async function addFeedPost(userId: string, input: AddFeedPostInput) {
  await requireFeed(userId);
  const nativeId = input.postId ?? (input.platform === "x" ? xPostId(input.url) : undefined);
  const key = dedupeKey(input, nativeId);
  const data = {
    userId,
    platform: input.platform,
    dedupeKey: key,
    nativeId: nativeId ?? null,
    nativeUrl: input.url ?? null,
    publishedAt: new Date(input.publishedAt),
    content: feedContent(input) as unknown as Prisma.InputJsonValue,
    providerData: providerData(input, nativeId) ?? Prisma.DbNull,
  };
  let created = true;
  let item: FeedItem;
  try {
    item = await prisma.feedItem.create({ data });
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") throw error;
    created = false;
    item = await prisma.feedItem.findUniqueOrThrow({ where: { userId_dedupeKey: { userId, dedupeKey: key } } });
  }
  return {
    id: item.id,
    created,
    seen: item.seenAt !== null,
    actions: itemActions(item),
    unreadCount: await unreadFeedCount(userId, true),
  };
}

/** Connected personal accounts that can like or comment on Feed posts. */
async function actionAccounts(userId: string) {
  const platforms = FEED_PLATFORMS.filter((platform) => FEED_ACTIONS[platform].like || FEED_ACTIONS[platform].reply);
  const accounts = await prisma.connectedAccount.findMany({
    where: { userId, workspaceId: null, platform: { in: storedPlatformNames(platforms) } },
    select: { id: true, platform: true, username: true, displayName: true, scope: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return accounts.map(({ scope, ...account }) => {
    const platform = account.platform === "twitter" ? "x" : account.platform;
    return { ...account, platform, canLike: platform !== "x" || hasInboxScopes(scope, ["like.write"]) };
  });
}

/**
 * The reader's position: the most recent items already seen, for scrolling back,
 * followed by unread items oldest first. Pass `after` to page further unread items.
 */
export async function getFeed(userId: string, options: { after?: string; limit?: number } = {}) {
  await requireFeed(userId);
  const limit = Math.min(Math.max(options.limit ?? DEFAULT_PAGE, 1), 50);
  const after = options.after
    ? await prisma.feedItem.findFirst({ where: { id: options.after, userId }, select: { id: true, publishedAt: true } })
    : null;
  const unreadWhere: Prisma.FeedItemWhereInput = {
    userId,
    seenAt: null,
    ...(after
      ? {
          OR: [{ publishedAt: { gt: after.publishedAt } }, { publishedAt: after.publishedAt, id: { gt: after.id } }],
        }
      : {}),
  };
  const [unread, history, unreadCount, accounts] = await Promise.all([
    prisma.feedItem.findMany({
      where: unreadWhere,
      orderBy: [{ publishedAt: "asc" }, { id: "asc" }],
      take: limit + 1,
    }),
    options.after
      ? Promise.resolve([])
      : prisma.feedItem.findMany({
          where: { userId, seenAt: { not: null } },
          orderBy: [{ seenAt: "desc" }, { id: "desc" }],
          take: HISTORY,
        }),
    unreadFeedCount(userId),
    options.after ? Promise.resolve(undefined) : actionAccounts(userId),
  ]);
  return {
    unreadCount,
    history: history.reverse().map((item) => serializeFeedItem(item)),
    unread: unread.slice(0, limit).map((item) => serializeFeedItem(item)),
    hasMore: unread.length > limit,
    ...(accounts ? { accounts } : {}),
  };
}

export async function markFeedItemSeen(userId: string, itemId: string) {
  await requireFeed(userId);
  const result = await prisma.feedItem.updateMany({
    where: { id: itemId, userId, seenAt: null },
    data: { seenAt: new Date() },
  });
  if (!result.count && !(await prisma.feedItem.findFirst({ where: { id: itemId, userId }, select: { id: true } })))
    throw new NotFoundError("Feed post not found");
  return { unreadCount: await unreadFeedCount(userId) };
}

async function ownedFeedItem(userId: string, itemId: string) {
  const item = await prisma.feedItem.findFirst({ where: { id: itemId, userId } });
  if (!item) throw new NotFoundError("Feed post not found");
  return item;
}

/** The personal account that acts on the post: the requested one, or the oldest on that platform. */
async function actingAccount(userId: string, platform: string, accountId?: string) {
  const account = await prisma.connectedAccount.findFirst({
    where: {
      userId,
      workspaceId: null,
      platform: { in: storedPlatformNames([platform]) },
      ...(accountId ? { id: accountId } : {}),
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true },
  });
  if (!account)
    throw new BadRequestError(
      accountId
        ? "Choose one of your connected accounts on this platform."
        : "Connect an account on this platform to like or comment.",
    );
  return refreshedAccount(userId, account.id, null);
}

function providerTarget(item: FeedItem): SocialComment {
  return {
    nativeId: item.nativeId ?? "",
    nativePostId: item.nativeId ?? "",
    body: "",
    canReply: true,
    canLike: true,
    replyTarget: record(item.providerData),
  };
}

export async function likeFeedItem(userId: string, itemId: string, accountId?: string) {
  await requireFeed(userId);
  const item = await ownedFeedItem(userId, itemId);
  await assertActiveSubscription(userId, { action: "like_feed_post" });
  if (item.liked) return serializeFeedItem(item);
  if (!itemActions(item).like) throw new BadRequestError("Likes are unavailable for this post.");
  const account = await actingAccount(userId, item.platform, accountId);
  if (item.platform === "x" && !hasInboxScopes(account.scope, ["like.write"]))
    throw new BadRequestError("Reconnect X with permission to like posts.");
  const attemptAt = new Date();
  const claim = await prisma.feedItem.updateMany({
    where: {
      id: item.id,
      userId,
      liked: false,
      OR: [
        { likeStatus: null },
        { likeStatus: { not: "pending" } },
        { likeAttemptAt: { lt: new Date(attemptAt.getTime() - ACTION_TIMEOUT_MS) } },
      ],
    },
    data: { likeStatus: "pending", likeAttemptAt: attemptAt, likeError: null, likeAccountId: account.id },
  });
  if (!claim.count) return serializeFeedItem(await ownedFeedItem(userId, itemId));
  const response = await likeSocialItem({ account: socialAccount(account), target: providerTarget(item) }).catch(
    () => ({
      ok: false as const,
      error: { code: "uncertain" as const, message: "Check the platform to confirm the like." },
    }),
  );
  await prisma.feedItem.updateMany({
    where: { id: item.id, userId, likeAttemptAt: attemptAt },
    data: response.ok
      ? { liked: true, likeStatus: "sent", likeError: null }
      : { likeStatus: definitelyFailed(response.error) ? "failed" : "uncertain", likeError: response.error.message },
  });
  return serializeFeedItem(await ownedFeedItem(userId, itemId));
}

export async function replyToFeedItem(userId: string, itemId: string, input: { body: string; accountId?: string }) {
  await requireFeed(userId);
  const body = input.body.trim();
  if (!body || body.length > 5000) throw new BadRequestError("Comments must be between 1 and 5,000 characters.");
  const item = await ownedFeedItem(userId, itemId);
  if (!itemActions(item).reply) throw new BadRequestError("Comments are unavailable for this post.");
  if (item.replyStatus === "sent") throw new ConflictError("You already commented on this post.");
  if (actionStatus(item.replyStatus, item.replyAttemptAt) === "uncertain")
    throw new ConflictError("Check the platform for your earlier comment before sending another.");
  await assertActiveSubscription(userId, { action: "reply_to_feed_post" });
  const account = await actingAccount(userId, item.platform, input.accountId);
  const attemptAt = new Date();
  const claim = await prisma.feedItem.updateMany({
    where: {
      id: item.id,
      userId,
      // An interrupted write may have reached the platform. Only retry a definite failure.
      OR: [{ replyStatus: null }, { replyStatus: "failed" }],
    },
    data: {
      replyStatus: "pending",
      replyAttemptAt: attemptAt,
      replyBody: body,
      replyError: null,
      replyAccountId: account.id,
    },
  });
  if (!claim.count) throw new ConflictError("A comment on this post is already being sent.");
  const response = await replyToSocialComment({
    account: socialAccount(account),
    target: providerTarget(item),
    text: body,
  }).catch(() => ({
    ok: false as const,
    error: { code: "uncertain" as const, message: "Check the platform to confirm delivery." },
  }));
  await prisma.feedItem.updateMany({
    where: { id: item.id, userId, replyAttemptAt: attemptAt },
    data: response.ok
      ? { replyStatus: "sent", replyNativeUrl: safeNativeUrl(response.data.nativeUrl) ?? null, replyError: null }
      : {
          replyStatus: definitelyFailed(response.error) ? "failed" : "uncertain",
          replyError: response.error.message,
        },
  });
  return serializeFeedItem(await ownedFeedItem(userId, itemId));
}
