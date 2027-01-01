import { Feature, Prisma } from "@prisma/client";
import {
  FirstCommentSettingsSchema,
  ImageFitSchema,
  canFitImageIssue,
  getThreadsVideoProcessing,
  IMAGE_FIT_HELP,
  AccountIdsSchema,
  AccountOptionsMapSchema,
  PlacementResultSchema,
  StoryPlacementSchema,
  type RepostSettings,
} from "@simple-post/sdk";
import { z } from "zod";

import { postStepForMode, recordPostStep } from "@/lib/analytics/post-steps";
import { getTrialExpiryScheduleWarning } from "@/lib/billing/schedule-warning";
import {
  assertCanCreatePost,
  getBillingStatus,
  lockUserForQuota,
  toBillingSocialAccounts,
} from "@/lib/billing/subscriptions";
import { PostsModel } from "@/lib/db";
import { engagementPlatforms } from "@/lib/engagement";
import { hasFeature, requireBigBang } from "@/lib/features";
import { executeImmediateFirstComment } from "@/lib/first-comment/dispatch";
import { buildPublishedFirstCommentState, normalizeFirstCommentSettings } from "@/lib/first-comment/settings";
import type { AuthoredMessage } from "@/lib/i18n/server";
import { authoredError, canonicalMessage, serverMessage, serverT } from "@/lib/i18n/server";
import { validationMessage, joinedValidationMessages } from "@/lib/i18n/validation-display";
import { resolveCampaignUtm } from "@/lib/link-utm/access";
import { keepFittedMedia, tagPostContent } from "@/lib/link-utm/apply";
import { LINK_UTM_DESCRIPTION, LinkUtmSchema, type LinkUtm } from "@/lib/link-utm/schema";
import { getConnectAccountsUrl } from "@/lib/mcp/connect-guidance";
import { McpToolError } from "@/lib/mcp/tool-errors";
import { mcpWorkspaceId, resolveMcpWorkspace } from "@/lib/mcp/workspace-scope";
import { ingestPostMedia } from "@/lib/media-ingestion";
import { getCredentialIssuesForPublishTime } from "@/lib/oauth/credential-health";
import { postToAccounts, getPostingSummary } from "@/lib/posting";
import { toAccountResultsMap, videoPlacementsChanged } from "@/lib/posting/account-results";
import { latestPublishTime } from "@/lib/posting/account-schedules";
import { deferPostRetry } from "@/lib/posting/defer-post-retry";
import { isMetaMediaRetry } from "@/lib/posting/meta-media-retry";
import { disconnectedPublications } from "@/lib/posting/published-links";
import { getCredentialIssuesForSchedule } from "@/lib/posting/schedule-credentials";
import { scheduleTikTokRetry } from "@/lib/posting/schedule-tiktok-retry";
import { longestThreadLength } from "@/lib/posting/thread-length";
import { getTikTokPostRecovery, recoveryForResult } from "@/lib/posting/tiktok-recovery";
import { executePostUpdate } from "@/lib/posting/update-post";
import { prisma } from "@/lib/prisma";
import { assertNoUnresolvedQuotes, validateQuoteSource } from "@/lib/quote/source";
import { buildQuoteTargets } from "@/lib/quote/targets";
import { buildPublishedRepostState, resolvePostRepostSettings } from "@/lib/repost/settings";
import { requireBigBangScheduling } from "@/lib/scheduling/access";
import { ConflictError, ForbiddenError, sanitizeForJson } from "@/lib/utils/errors";
import { deleteMediaFiles } from "@/lib/utils/media-cleanup";
import { queueStorageDeletion } from "@/lib/utils/storage-lifecycle";
import { hasDocumentMedia } from "@/lib/validation/document-content";
import { validatePostForAccounts } from "@/lib/validation/sdk-validation";
import { usesAdvancedScheduling } from "@/lib/validations/posts";
import { dispatchPostWebhooks } from "@/lib/webhooks";
import type { AccountOverridesMap, AccountResultsMap, MediaFile, SocialPost, ThreadSegment } from "@/types";

import { youtubeDestinations } from "../youtube-access";

import { resolveMcpAccountOptions } from "./account-options";
import { listAccounts, mcpAccountIdentitySchema, mcpAccountSchema } from "./accounts";
import {
  assertOverridesTargetAccounts,
  getMcpAccountOverridesSchema,
  getMcpMediaArraySchema,
  getMcpMediaItemSchema,
  MCP_ACCOUNT_OVERRIDES_DESCRIPTION,
  mcpThreadArraySchema,
  mcpThreadSchema,
  mcpThreadSegmentSchema,
  toAccountOverrides,
  toMediaFiles,
  toThreadSegments,
} from "./media-schema";
import {
  BIGBANG_POSTING_MODE_DESCRIPTION,
  bigBangPostFields,
  bigBangPostOutput,
  bigBangPostOutputFields,
  nextSlotOutput,
  nextSlotOutputSchema,
  planNewPostSchedule,
  planUpdatedPostSchedule,
  type PlannedPostSchedule,
} from "./scheduling";
import {
  createValidatePostOutputSchema,
  toMcpValidationResult,
  validatePost,
  validateResolvedPost,
} from "./validation";

export function createCreatePostSchema(includeDocuments = false) {
  return z.object({
    imageFit: ImageFitSchema.optional(),
    message: z.string().describe("The post text content"),
    accountIds: AccountIdsSchema.describe(
      "IDs of connected accounts to post to. Use list_accounts to get available IDs.",
    ),
    accountOptions: AccountOptionsMapSchema.optional().describe(
      'Platform settings keyed by account ID, not platform name. For a single video on Instagram or Facebook Pages, set placement to "post" (default), "story", or "both". Pinterest requires a real boardId supplied by the user; no MCP board-listing tool is available. TikTok defaults to PUBLIC_TO_EVERYONE when privacy is omitted. Pass privacyLevel to override, e.g. {"ACCOUNT_ID":{"privacyLevel":"SELF_ONLY"}} for only me. Explicit privacyLevel or legacy visibility choices are preserved. Use get_tiktok_creator_info to inspect allowed choices. For TikTok photo carousels pass 1–35 image URLs, autoAddMusic (defaults to true for photo Direct Post; pass false for no music), photoCoverIndex (zero-based, default 0), title (90 characters, defaults to the start of message), and description (4000 characters, defaults to the full message including hashtags). Set publishMode:"draft" to upload to the TikTok inbox and manually add music/edit/publish; omit autoAddMusic or set false. Use postingMode:"now" (or "schedule") for the upload to run; postingMode:"draft" only saves a SimplePost draft. Also supports allowComment, allowDuet, allowStitch and commercial disclosure choices.',
    ),
    media: getMcpMediaArraySchema(includeDocuments)
      .optional()
      .describe(
        includeDocuments
          ? 'Optional images, videos, or a LinkedIn PDF document to attach. Each item must have a public URL. External URLs are imported into SimplePost storage before saving or publishing. For an Instagram photo carousel, pass multiple ordered image items (up to 10); Instagram requires media. For a LinkedIn PDF carousel, pass one item with type "document" and an optional title (LinkedIn only). TikTok video posts use a video item. A carousel is not a generated slideshow video.'
          : "Optional images/videos to attach. Each item must have a public URL. External URLs are imported into SimplePost storage before saving or publishing. For an Instagram photo carousel, pass multiple ordered image items (up to 10); Instagram requires media. TikTok video posts use a video item. A carousel is not a generated slideshow video.",
      ),
    thread: mcpThreadSchema,
    accountOverrides: getMcpAccountOverridesSchema(includeDocuments)
      .optional()
      .describe(MCP_ACCOUNT_OVERRIDES_DESCRIPTION),
    postingMode: z
      .enum(["now", "schedule", "draft"])
      .default("now")
      .describe(
        "'now' to post immediately, 'schedule' to schedule for later, or 'draft' to save in SimplePost without uploading. To upload to TikTok inbox, use 'now' with accountOptions[accountId].publishMode='draft'",
      ),
    scheduledFor: z
      .string()
      .datetime({ offset: true })
      .optional()
      .describe(
        "Required when postingMode is 'schedule'; ignored for 'draft'. Use a full ISO 8601 datetime with timezone: YYYY-MM-DDTHH:mm:ssZ or YYYY-MM-DDTHH:mm:ss+HH:mm (examples: 2026-05-01T14:30:00Z, 2026-05-01T16:30:00+02:00). Never send date-only or local time without timezone.",
      ),
    quotePostId: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Optional SimplePost post ID to quote. Use inspect_posts to find the user's published or scheduled source post; never invent this ID. Scheduled sources may only be quoted by a post scheduled after them.",
      ),
    firstComment: FirstCommentSettingsSchema.optional().describe(
      "Optional first comment posted automatically after this post publishes. Pass { enabled: true, text: '...', delayMinutes: 0 } to post immediately with the post, or set delayMinutes > 0 (up to 10080 minutes / 7 days) to delay the first comment. Ready out of the box on X, Bluesky, Threads, LinkedIn, and Telegram; also works on Facebook and Instagram when comment permissions are granted on the account.",
    ),
    utm: LinkUtmSchema.optional().describe(LINK_UTM_DESCRIPTION),
    idempotencyKey: z
      .string()
      .min(1)
      .max(255)
      .optional()
      .describe(
        "Optional unique key making creation idempotent. If a post was already created with this key, the original post is returned instead of creating and publishing a duplicate. Recommended when retrying after a timeout.",
      ),
  });
}

export const createPreviewPostSchema = createCreatePostSchema;
export const previewPostSchema = createCreatePostSchema(false);
export const createPostSchema = previewPostSchema;
/** Adds categories, per-account times and "next_slot". Only advertised with BIGBANG. */
export const bigBangCreatePostSchema = createCreatePostSchema(true).extend({
  postingMode: z
    .enum(["now", "schedule", "draft", "next_slot"])
    .default("now")
    .describe(createPostSchema.shape.postingMode.description! + BIGBANG_POSTING_MODE_DESCRIPTION),
  ...bigBangPostFields,
});
type CreatePostInput = z.infer<typeof bigBangCreatePostSchema>;

const recoverySchema = z.object({
  code: z.string(),
  title: z.string(),
  message: z.string(),
  state: z.string(),
  automaticRetry: z.boolean(),
  canScheduleRetry: z.boolean(),
  actions: z.array(z.string()),
  tool: z.string(),
  instructions: z.string(),
});

const mcpPostSchema = z.object({
  id: z.string(),
  message: z.string(),
  accountIds: z.array(z.string()),
  accountOptions: AccountOptionsMapSchema,
  scheduledFor: z.string().nullable(),
  status: z.string(),
  recovery: recoverySchema.optional(),
  publishedAt: z.string().nullable(),
  repostEnabled: z.boolean(),
  repostDelayHours: z.number(),
  repostDueAt: z.string().nullable(),
  repostStatus: z.string(),
  firstCommentEnabled: z.boolean(),
  firstCommentText: z.string().nullable(),
  firstCommentDelayMinutes: z.number(),
  firstCommentDueAt: z.string().nullable(),
  firstCommentStatus: z.string(),
  firstCommentedAt: z.string().nullable(),
  firstCommentErrorMessage: z.string().nullable(),
  quotePostId: z.string().nullable(),
});

const replyVerificationFields = {
  parentPostId: z.string().optional().describe("Parent ID reported by Threads after publishing."),
  replyVerification: z
    .enum(["verified", "mismatch", "unverified"])
    .optional()
    .describe("A reply has already published. Do not retry if the parent differs or cannot be verified."),
};

const threadSegmentResultSchema = z.object({
  ...replyVerificationFields,
  index: z.number(),
  success: z.boolean(),
  postId: z.string().optional(),
  postUrl: z.string().optional(),
  error: z.string().optional(),
  message: z.string().optional(),
});

const postingResultSchema = z.object({
  ...replyVerificationFields,
  accountId: z.string(),
  platform: z.string(),
  success: z.boolean(),
  error: z.string().optional(),
  message: z.string().optional(),
  postUrl: z.string().optional(),
  postId: z.string().optional(),
  threadResults: z.array(threadSegmentResultSchema).optional(),
  placementResults: z.array(PlacementResultSchema).optional(),
  recovery: recoverySchema.optional(),
});

const scheduleWarningSchema = z.object({
  code: z.literal("TRIAL_EXPIRES_BEFORE_PUBLISH"),
  message: z.string(),
  trialExpiresAt: z.string(),
});

export function createPreviewPostOutputSchema(includeDocuments = false) {
  return z.object({
    kind: z.literal("preview"),
    message: z.string(),
    postingMode: z.enum(["now", "schedule", "draft"]),
    scheduledFor: z.string().nullable(),
    quotePostId: z.string().nullable(),
    firstComment: FirstCommentSettingsSchema.nullable(),
    ...(includeDocuments ? { utm: LinkUtmSchema.optional() } : {}),
    mediaCount: z.number(),
    accounts: z.array(mcpAccountIdentitySchema.extend({ placement: StoryPlacementSchema.optional() })),
    validation: createValidatePostOutputSchema(includeDocuments),
    summary: z.object({
      accountCount: z.number(),
      mediaCount: z.number(),
      threadSegmentCount: z.number(),
      errorCount: z.number(),
      warningCount: z.number(),
    }),
  });
}

export const previewPostOutputSchema = createPreviewPostOutputSchema(false);
type PreviewPostOutput = z.infer<ReturnType<typeof createPreviewPostOutputSchema>>;

export function createCreatePostOutputSchema(includeDocuments = false) {
  return z.object({
    imageFitHelp: z.string().optional(),
    validation: createValidatePostOutputSchema(includeDocuments)
      .optional()
      .describe(
        "Platform validation for the content that was saved. A draft is saved even when this reports errors, so check isValid before telling the user the post is ready to go out. Absent only when idempotencyKey replayed an earlier post.",
      ),
    kind: z.literal("post"),
    message: z.string(),
    postingMode: z.enum(["now", "schedule", "draft"]),
    mediaCount: z.number(),
    post: includeDocuments ? mcpPostSchema.extend({ utm: LinkUtmSchema.optional() }) : mcpPostSchema,
    postingResults: z.array(postingResultSchema),
    warnings: z.array(scheduleWarningSchema).optional(),
    summary: z.object({
      accountCount: z.number(),
      mediaCount: z.number(),
      threadSegmentCount: z.number(),
      successCount: z.number(),
      failureCount: z.number(),
      scheduledCount: z.number(),
      draftCount: z.number(),
      overallSuccess: z.boolean(),
      replayed: z
        .boolean()
        .optional()
        .describe("True when this response returns a previously created post matched by idempotencyKey."),
    }),
  });
}

export const createPostOutputSchema = createCreatePostOutputSchema(false);

export const NATIVE_HISTORY_FIELDS = { nativeHistory: true, workspaceId: true } as const;

export const inspectPostsSchema = z.object({
  nativeHistory: z
    .boolean()
    .optional()
    .describe(
      "List only posts tracked from the social platforms, including posts made outside SimplePost. Use status posted or all.",
    ),
  workspaceId: mcpWorkspaceId.describe("Optional team workspace for tracked native posts. Omit for Personal."),
  status: z
    .enum(["drafts", "scheduled", "posted", "failed", "all"])
    .default("all")
    .describe(
      "Which post status to inspect. Use 'all' to inspect drafts, scheduled, already posted, and failed posts.",
    ),
  postId: z
    .string()
    .optional()
    .describe("Optional exact SimplePost post ID to inspect. When provided, status, page, and limit are ignored."),
  page: z.number().int().min(1).default(1).describe("Page number for a single status listing."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(10)
    .describe("Maximum posts to return. For status='all', this is the maximum returned per status."),
  categoryId: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe(
      'Only posts in this category (ID from list_post_categories), or "none" for posts without a category. Ignored with postId.',
    ),
});

export function createUpdateScheduledPostSchema(includeDocuments = false) {
  return z.object({
    expectedUpdatedAt: z.iso
      .datetime()
      .optional()
      .describe("Version returned by inspect_posts; reject stale edits when provided."),
    imageFit: ImageFitSchema.optional(),
    postId: z
      .string()
      .describe(
        "ID of a draft, upcoming scheduled post, or recoverable TikTok failure. Use inspect_posts. For a failed TikTok post, change only scheduledFor and postingMode='schedule'; keep content and destinations intact.",
      ),
    postingMode: z
      .enum(["draft", "schedule"])
      .optional()
      .describe(
        "Set to 'draft' to save as a draft or 'schedule' to schedule for later. Omit to keep the current state.",
      ),
    message: z.string().optional().describe("Replacement root post text. Omit to keep the current text."),
    accountIds: AccountIdsSchema.optional().describe(
      "Replacement connected account IDs. Use list_accounts to get valid IDs. Omit to keep current targets.",
    ),
    accountOptions: AccountOptionsMapSchema.optional().describe(
      "Replacement platform settings keyed by account ID. Instagram and Facebook video placement accepts post, story, or both. Also includes TikTok privacyLevel, publishMode (public or draft for TikTok inbox upload), autoAddMusic (photo Direct Post only), title, description, and photoCoverIndex. Use get_tiktok_creator_info for allowed privacy choices. Omit to keep current settings; when supplied, this replaces the entire map.",
    ),
    media: getMcpMediaArraySchema(includeDocuments)
      .nullable()
      .optional()
      .describe(
        includeDocuments
          ? 'Replacement root media array. Each item is {"type":"image"|"video"|"document","url":"https://...","thumbnailUrl"?,"title"?}. Omit to keep current root media; pass null or [] to clear root media.'
          : 'Replacement root media array. Each item is {"type":"image"|"video","url":"https://...","thumbnailUrl"?}. Omit to keep current root media; pass null or [] to clear root media.',
      ),
    thread: mcpThreadArraySchema
      .nullable()
      .optional()
      .describe(
        'Replacement follow-ups. Each requires "message". Omit "media" to keep attachments at that position, supply an array to replace them or [] to clear them. Omit to keep current thread; pass null or [] to clear all follow-up segments.',
      ),
    accountOverrides: getMcpAccountOverridesSchema(includeDocuments)
      .nullable()
      .optional()
      .describe(
        `Replacement per-account content map. ${MCP_ACCOUNT_OVERRIDES_DESCRIPTION} When supplied, this replaces the entire map; media already attached to an account's thread segment is kept at the same position. Omit to keep current overrides; pass null or {} to make every account use the shared content.`,
      ),
    scheduledFor: z
      .string()
      .datetime({ offset: true })
      .optional()
      .describe(
        "Replacement future scheduled time as a full ISO 8601 datetime with timezone. Omit to keep the current scheduled time. Providing this for a draft moves it to scheduled.",
      ),
    quotePostId: z
      .string()
      .min(1)
      .nullable()
      .optional()
      .describe(
        "Replacement SimplePost source to quote. Use inspect_posts to find a published or scheduled post ID; pass null to remove the quote relationship, or omit to keep it.",
      ),
    utm: LinkUtmSchema.nullable().optional().describe(LINK_UTM_DESCRIPTION),
    firstComment: FirstCommentSettingsSchema.nullable()
      .optional()
      .describe(
        "Replacement first comment configuration. Pass { enabled: true, text: '...', delayMinutes: 0 } (or delayMinutes > 0 for delayed posting), pass null or { enabled: false } to disable/remove it, or omit to keep the current first comment.",
      ),
  });
}

/** Without the BIGBANG fields: what update_scheduled_post advertises to every account. */
export const updateScheduledPostSchema = createUpdateScheduledPostSchema(false);

/** Adds categories, per-account times and "next_slot". Only advertised with BIGBANG. */
export const bigBangUpdateScheduledPostSchema = createUpdateScheduledPostSchema(true).extend({
  postingMode: z
    .enum(["draft", "schedule", "next_slot"])
    .optional()
    .describe(
      "Set to 'draft' to save as a draft or 'schedule' to schedule for later. Omit to keep the current state." +
        BIGBANG_POSTING_MODE_DESCRIPTION,
    ),
  ...bigBangPostFields,
});

export const discardScheduledPostSchema = z.object({
  expectedUpdatedAt: z.iso.datetime().optional(),
  postId: z
    .string()
    .describe("ID of the draft or future scheduled SimplePost post to discard. Use inspect_posts to find it."),
});

function createStoredMediaSchema(includeDocuments = false) {
  return getMcpMediaItemSchema(includeDocuments).extend({
    id: z.string().optional(),
    filename: z.string().optional(),
    size: z.number().optional(),
  });
}

type StoredMedia = z.infer<ReturnType<typeof createStoredMediaSchema>>;

function createStoredThreadSegmentSchema(includeDocuments = false) {
  return mcpThreadSegmentSchema.extend({
    media: z.array(createStoredMediaSchema(includeDocuments)).optional(),
  });
}

type StoredThreadSegment = z.infer<ReturnType<typeof createStoredThreadSegmentSchema>>;

function createStoredAccountOverrideSchema(includeDocuments = false) {
  return z.object({
    message: z.string().optional(),
    media: z.array(createStoredMediaSchema(includeDocuments)).optional(),
    thread: z.array(createStoredThreadSegmentSchema(includeDocuments)).optional(),
  });
}

type StoredAccountOverride = z.infer<ReturnType<typeof createStoredAccountOverrideSchema>>;

const managedPostStatusSchema = z.enum(["draft", "scheduled", "pending", "posted", "failed"]);

function createManagedPostSchema(includeDocuments = false) {
  return z.object({
    id: z.string(),
    message: z.string(),
    accountIds: z.array(z.string()),
    accountOptions: AccountOptionsMapSchema,
    accounts: z.array(mcpAccountSchema),
    media: z.array(createStoredMediaSchema(includeDocuments)),
    thread: z.array(createStoredThreadSegmentSchema(includeDocuments)),
    accountOverrides: z
      .record(z.string(), createStoredAccountOverrideSchema(includeDocuments))
      .describe("Per-account content that replaces the shared message, media, or thread for that account."),
    scheduledFor: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
    publishedAt: z.string().nullable(),
    status: managedPostStatusSchema,
    disconnectedPublications: z
      .array(
        z.object({
          // Older receipts can predate the platform field.
          platform: z.string().optional(),
          postId: z.string().optional(),
          postUrl: z.string().optional(),
        }),
      )
      .optional(),
    errorMessage: z.string().nullable(),
    placementResults: z.record(z.string(), z.array(PlacementResultSchema)).optional(),
    recovery: recoverySchema.optional(),
    repostEnabled: z.boolean(),
    repostDelayHours: z.number(),
    repostDueAt: z.string().nullable(),
    repostStatus: z.string().nullable(),
    repostedAt: z.string().nullable(),
    repostErrorMessage: z.string().nullable(),
    firstCommentEnabled: z.boolean(),
    firstCommentText: z.string().nullable(),
    firstCommentDelayMinutes: z.number(),
    firstCommentDueAt: z.string().nullable(),
    firstCommentStatus: z.string().nullable(),
    firstCommentedAt: z.string().nullable(),
    firstCommentErrorMessage: z.string().nullable(),
    ...(includeDocuments ? { utm: LinkUtmSchema.optional() } : {}),
    quotePostId: z.string().nullable(),
    mediaCount: z.number(),
    threadSegmentCount: z.number(),
    analytics: z
      .object({
        views: z.number().nullable(),
        likes: z.number().nullable(),
        comments: z.number().nullable(),
        shares: z.number().nullable(),
        engagements: z.number().nullable(),
        updatedAt: z.string().nullable(),
        hasData: z.boolean(),
      })
      .nullable()
      .optional()
      .describe(
        "Cached totals for supported platforms on posted posts. YouTube metrics are available only in the signed-in SimplePost app.",
      ),
  });
}

type ManagedPost = z.infer<typeof bigBangManagedPostSchema>;

const paginationSchema = z
  .object({
    page: z.number(),
    limit: z.number(),
    total: z.number(),
    totalPages: z.number(),
    hasNextPage: z.boolean(),
    hasPreviousPage: z.boolean(),
  })
  .nullable();

export function createInspectPostsOutputSchema(includeDocuments = false) {
  return z.object({
    kind: z.literal("posts"),

    status: z.enum(["drafts", "scheduled", "posted", "failed", "all", "single"]),
    posts: z.array(createManagedPostSchema(includeDocuments)),
    pagination: paginationSchema,
    summary: z.object({
      totalReturned: z.number(),
      draftCount: z.number(),
      scheduledCount: z.number(),
      postedCount: z.number(),
      failedCount: z.number(),
    }),
    connectAccountsUrl: z
      .string()
      .optional()
      .describe(
        "Present only when no account is connected, even if earlier posts remain: the SimplePost page where the user connects one.",
      ),
  });
}

export const inspectPostsOutputSchema = createInspectPostsOutputSchema(false);

export function createUpdateScheduledPostOutputSchema(includeDocuments = false) {
  return z.object({
    kind: z.literal("scheduled_post_update"),
    post: createManagedPostSchema(includeDocuments),
    validation: createValidatePostOutputSchema(includeDocuments).optional(),
    retryKind: z.literal("story").optional(),
    warnings: z.array(scheduleWarningSchema).optional(),
    summary: z.object({
      updated: z.boolean(),
      messageChanged: z.boolean(),
      accountsChanged: z.boolean(),
      mediaChanged: z.boolean(),
      threadChanged: z.boolean(),
      accountOverridesChanged: z.boolean(),
      statusChanged: z.boolean(),
      scheduledForChanged: z.boolean(),
      quoteChanged: z.boolean(),
      firstCommentChanged: z.boolean(),
    }),
  });
}

export const updateScheduledPostOutputSchema = createUpdateScheduledPostOutputSchema(false);

export function createDiscardScheduledPostOutputSchema(includeDocuments = false) {
  return z.object({
    kind: z.literal("scheduled_post_discard"),
    post: createManagedPostSchema(includeDocuments),
    summary: z.object({
      discarded: z.boolean(),
      deletedMediaCount: z.number(),
    }),
  });
}

export const discardScheduledPostOutputSchema = createDiscardScheduledPostOutputSchema(false);

// Output shapes for accounts with advanced scheduling: the same
// results plus the post's category and per-account times. Other accounts keep
// the schemas above untouched.
const bigBangManagedPostSchema = createManagedPostSchema(true).extend({
  ...bigBangPostOutputFields,
  utm: LinkUtmSchema.optional(),
});

export const bigBangCreatePostOutputSchema = createCreatePostOutputSchema(true).extend({
  post: mcpPostSchema.extend({ ...bigBangPostOutputFields, utm: LinkUtmSchema.optional() }),
  nextSlot: nextSlotOutputSchema
    .optional()
    .describe('Present for postingMode "next_slot": the slot each account was scheduled into.'),
});
export const bigBangInspectPostsOutputSchema = inspectPostsOutputSchema.extend({
  posts: z.array(bigBangManagedPostSchema),
});
export const bigBangUpdateScheduledPostOutputSchema = createUpdateScheduledPostOutputSchema(true).extend({
  post: bigBangManagedPostSchema,
  nextSlot: bigBangCreatePostOutputSchema.shape.nextSlot,
  summary: updateScheduledPostOutputSchema.shape.summary.extend({
    categoryChanged: z.boolean().optional(),
    accountSchedulesChanged: z.boolean().optional(),
  }),
});
export const bigBangDiscardScheduledPostOutputSchema = discardScheduledPostOutputSchema.extend({
  post: bigBangManagedPostSchema,
});

/** Result options: whether to include the BIGBANG fields, and the platform of each account. */
export interface BigBangResultOptions {
  bigBangEnabled?: boolean;
}

function resolveScheduledFor(input: {
  postingMode?: "now" | "schedule" | "draft";
  scheduledFor?: string;
}): Date | null {
  const postingMode = input.postingMode ?? "now";
  if (postingMode === "draft") {
    return null;
  }

  if (postingMode === "now") {
    return new Date();
  }

  if (!input.scheduledFor) {
    throw new Error(
      "To schedule this post, please provide the date and time it should be published (the scheduledFor field).",
    );
  }

  const scheduledFor = new Date(input.scheduledFor);
  if (Number.isNaN(scheduledFor.getTime())) {
    throw new TypeError(
      "The scheduled time isn't a valid date. Use an ISO 8601 datetime with a timezone, like 2026-05-01T14:30:00Z.",
    );
  }
  if (scheduledFor <= new Date()) {
    throw new Error("That scheduled time has already passed — please pick a time in the future.");
  }

  return scheduledFor;
}

function missingAccountsError(requestedIds: string[], foundIds: string[]): Error {
  const missing = requestedIds.filter((id) => !foundIds.includes(id));
  const list = missing.length > 0 ? missing.join(", ") : requestedIds.join(", ");
  return new Error(
    `These accounts aren't connected to SimplePost: ${list}. Call list_accounts to see the available accounts.`,
  );
}

const POST_NOT_FOUND_MESSAGE =
  "Couldn't find that post — it may have been deleted. Use inspect_posts to list your current posts.";

function mapPost(
  post: {
    id: string;
    message: string;
    accountIds: string[];
    accountOptions?: SocialPost["accountOptions"];
    scheduledFor: Date | null;
    status: string;
    errorDetails?: SocialPost["errorDetails"];
    publishedAt?: Date | null;
    repostEnabled?: boolean;
    repostDelayHours?: number;
    repostDueAt?: Date | null;
    repostStatus?: string;
    firstCommentEnabled?: boolean;
    firstCommentText?: string | null;
    firstCommentDelayMinutes?: number;
    firstCommentDueAt?: Date | null;
    firstCommentStatus?: string;
    firstCommentedAt?: Date | null;
    firstCommentErrorMessage?: string | null;
    quotePostId?: string | null;
    categoryId?: string | null;
    category?: SocialPost["category"];
    accountSchedules?: SocialPost["accountSchedules"];
    utm?: LinkUtm | null;
  },
  bigBang?: { platformByAccount: ReadonlyMap<string, string> },
) {
  return {
    id: post.id,
    message: post.message,
    accountIds: post.accountIds,
    accountOptions: post.accountOptions ?? {},
    scheduledFor: post.scheduledFor?.toISOString() ?? null,
    status: post.status,
    recovery: getTikTokPostRecovery({ status: post.status as SocialPost["status"], errorDetails: post.errorDetails }),
    publishedAt: post.publishedAt?.toISOString() ?? null,
    repostEnabled: post.repostEnabled ?? false,
    repostDelayHours: post.repostDelayHours ?? 12,
    repostDueAt: post.repostDueAt?.toISOString() ?? null,
    repostStatus: post.repostStatus ?? "not_applicable",
    firstCommentEnabled: post.firstCommentEnabled ?? false,
    firstCommentText: post.firstCommentText ?? null,
    firstCommentDelayMinutes: post.firstCommentDelayMinutes ?? 0,
    firstCommentDueAt: post.firstCommentDueAt?.toISOString() ?? null,
    firstCommentStatus: post.firstCommentStatus ?? "not_applicable",
    firstCommentedAt: post.firstCommentedAt?.toISOString() ?? null,
    firstCommentErrorMessage: post.firstCommentErrorMessage ?? null,
    quotePostId: post.quotePostId ?? null,
    ...(bigBang && bigBangPostOutput(post, bigBang.platformByAccount)),
    ...(post.utm ? { utm: post.utm } : {}),
  };
}

type ManagedPostStatus = z.infer<typeof managedPostStatusSchema>;

function mapManagedStatus(status: SocialPost["status"]): ManagedPostStatus {
  if (status === "published") return "posted";
  return status;
}

function mapStoredMedia(media: MediaFile): StoredMedia {
  return {
    id: media.id,
    type: media.type,
    url: media.url,
    thumbnailUrl: media.thumbnailUrl,
    altText: media.altText,
    title: media.title,
    filename: media.filename,
    size: media.size,
  };
}

function mapStoredThread(thread: ThreadSegment[] | undefined): StoredThreadSegment[] {
  return (thread ?? []).map((segment) => ({
    message: segment.message,
    media: segment.media?.map(mapStoredMedia),
  }));
}

function mapStoredAccountOverrides(overrides: AccountOverridesMap | undefined): Record<string, StoredAccountOverride> {
  return Object.fromEntries(
    Object.entries(overrides ?? {}).map(([accountId, override]) => [
      accountId,
      {
        ...(override.message === undefined ? {} : { message: override.message }),
        ...(override.media === undefined ? {} : { media: override.media.map((media) => mapStoredMedia(media)) }),
        ...(override.thread === undefined ? {} : { thread: mapStoredThread(override.thread) }),
      },
    ]),
  );
}

async function platformsByAccount(userId: string, accountIds: string[]): Promise<Map<string, string>> {
  const accounts = await getAccountMap(userId);
  return new Map(
    accountIds.flatMap((accountId) => {
      const account = accounts.get(accountId);
      return account ? [[accountId, account.platform] as const] : [];
    }),
  );
}

async function getAccountMap(userId: string, workspaceId?: string | null) {
  const result = workspaceId ? await listAccounts(userId, workspaceId) : await listAccounts(userId);
  return new Map(result.accounts.map((account) => [account.accountId, account]));
}

function mapManagedPost(
  post: SocialPost & { updatedAt: Date },
  accountMap: Awaited<ReturnType<typeof getAccountMap>>,
  bigBang?: boolean,
): ManagedPost {
  const thread = mapStoredThread(post.thread);
  const disconnected = disconnectedPublications(post);
  const placementResults = Object.fromEntries(
    Object.values(post.accountResults ?? {}).flatMap((result) =>
      result.placementResults ? [[result.accountId, result.placementResults]] : [],
    ),
  );
  return {
    ...(disconnected.length > 0 && { disconnectedPublications: disconnected }),
    ...(Object.keys(placementResults).length > 0 && { placementResults }),
    id: post.id,
    message: post.message,
    accountIds: post.accountIds,
    accountOptions: post.accountOptions ?? {},
    accounts: post.accountIds.map((accountId) => accountMap.get(accountId)).filter((account) => account !== undefined),
    media: post.media.map((media) => mapStoredMedia(media)),
    thread,
    accountOverrides: mapStoredAccountOverrides(post.accountOverrides),
    scheduledFor: post.scheduledFor?.toISOString() ?? null,
    createdAt: post.createdAt.toISOString(),
    updatedAt: post.updatedAt.toISOString(),
    publishedAt: post.publishedAt?.toISOString() ?? null,
    status: mapManagedStatus(post.status),
    errorMessage: post.errorMessage ?? null,
    recovery: getTikTokPostRecovery(post),
    repostEnabled: post.repostEnabled ?? false,
    repostDelayHours: post.repostDelayHours ?? 12,
    repostDueAt: post.repostDueAt?.toISOString() ?? null,
    repostStatus: post.repostStatus ?? "not_applicable",
    repostedAt: post.repostedAt?.toISOString() ?? null,
    repostErrorMessage: post.repostErrorMessage ?? null,
    firstCommentEnabled: post.firstCommentEnabled ?? false,
    firstCommentText: post.firstCommentText ?? null,
    firstCommentDelayMinutes: post.firstCommentDelayMinutes ?? 0,
    firstCommentDueAt: post.firstCommentDueAt?.toISOString() ?? null,
    firstCommentStatus: post.firstCommentStatus ?? "not_applicable",
    firstCommentedAt: post.firstCommentedAt?.toISOString() ?? null,
    firstCommentErrorMessage: post.firstCommentErrorMessage ?? null,
    quotePostId: post.quotePostId ?? null,
    ...(post.utm ? { utm: post.utm } : {}),
    mediaCount: post.media.length,
    threadSegmentCount: thread.length,
    ...(post.analytics === undefined ? {} : { analytics: post.analytics }),
    ...(bigBang &&
      bigBangPostOutput(post, new Map([...accountMap].map(([accountId, account]) => [accountId, account.platform])))),
  };
}

function countStatuses(posts: ManagedPost[]) {
  return {
    totalReturned: posts.length,
    draftCount: posts.filter((post) => post.status === "draft").length,
    scheduledCount: posts.filter((post) => post.status === "scheduled").length,
    postedCount: posts.filter((post) => post.status === "posted").length,
    failedCount: posts.filter((post) => post.status === "failed").length,
  };
}

async function getPostsForStatus(
  repository: PostsModel,
  status: "drafts" | "scheduled" | "posted" | "failed",
  options: { page: number; limit: number; category?: string },
) {
  if (status === "drafts") return await repository.getDraftPosts(options);
  if (status === "scheduled") return await repository.getScheduledPosts(options);
  if (status === "posted") return await repository.getPublishedPosts(options);
  return await repository.getFailedPosts(options);
}

function assertEditableManagedPost(post: SocialPost): void {
  if (post.status === "draft") {
    return;
  }
  if (post.status !== "scheduled") {
    throw new Error(
      `This post has already been ${post.status === "failed" ? "attempted" : "published"}, so it can no longer be edited or deleted here. Only drafts and upcoming scheduled posts can be changed.`,
    );
  }
  if (!post.scheduledFor || post.scheduledFor <= new Date()) {
    throw new Error(
      "This post is due to be published right now or already went out, so it can no longer be edited or deleted.",
    );
  }
}

function resolveUpdatedScheduledFor(value: string | undefined, currentValue: Date | null): Date {
  if (!value) {
    if (!currentValue) {
      throw new Error("To schedule this draft, please provide the date and time it should be published.");
    }
    return currentValue;
  }

  const scheduledFor = new Date(value);
  if (Number.isNaN(scheduledFor.getTime())) {
    throw new TypeError(
      "The scheduled time isn't a valid date. Use an ISO 8601 datetime with a timezone, like 2026-05-01T14:30:00Z.",
    );
  }
  if (scheduledFor <= new Date()) {
    throw new Error("That scheduled time has already passed — please pick a time in the future.");
  }

  return scheduledFor;
}

/**
 * A validation failure the caller can act on. When fitting would fix it the
 * diagnostic has to say so: a client that follows `recovery` rather than the
 * prose would otherwise read the default `stop` and never offer to fit.
 */
function validationFailureError(
  message: AuthoredMessage,
  canOfferImageFitting: boolean,
  logContext: { accountIds: string[]; platforms: string[] },
  threadsTextTooLong: boolean,
): McpToolError {
  return new McpToolError({
    suggestion: threadsTextTooLong
      ? "Propose a shorter Threads version. Ask for approval before saving and preserve all existing entries for other destinations when replacing accountOverrides."
      : undefined,
    code: canOfferImageFitting ? "POST_IMAGE_FIT_AVAILABLE" : "POST_VALIDATION_FAILED",
    message: canOfferImageFitting
      ? serverMessage("{{message}} {{help}}", { message, help: serverMessage(IMAGE_FIT_HELP) })
      : message,
    stage: canOfferImageFitting ? "media_validation" : "tool_execution",
    recovery: canOfferImageFitting ? "retry_with_image_fit" : "stop",
    maxAutomaticRetries: canOfferImageFitting ? 1 : 0,
    statusCode: 400,
    logContext,
  });
}

// A text edit keeps attachments at the same position. An explicit [] clears them.
function mergeThreadMedia(replacement: ThreadSegment[], current: ThreadSegment[] | undefined): ThreadSegment[] {
  return replacement.map((segment, index) => {
    if (segment.media !== undefined) return segment;
    const media = current?.[index]?.media;
    return media && media.length > 0 ? { ...segment, media } : segment;
  });
}

function collectThreadMedia(thread: ThreadSegment[] | undefined): MediaFile[] {
  return (thread ?? []).flatMap((segment) => segment.media ?? []);
}

function collectOverrideMedia(overrides: AccountOverridesMap | undefined): MediaFile[] {
  return Object.values(overrides ?? {}).flatMap((override) => [
    ...(override.media ?? []),
    ...collectThreadMedia(override.thread),
  ]);
}

function collectMediaForCleanup(post: Pick<SocialPost, "media" | "thread" | "accountOverrides">): MediaFile[] {
  return [...post.media, ...collectThreadMedia(post.thread), ...collectOverrideMedia(post.accountOverrides)];
}

async function assertCredentialsReadyForPublish(params: {
  accountIds: string[];
  postingMode: "now" | "schedule" | "draft";
  scheduledFor: Date | null;
  userId: string;
  /** Per-account times of a staggered post; each account is checked at its own time. */
  accountSchedules?: Array<{ accountId: string; scheduledFor: Date }>;
}): Promise<void> {
  if (params.postingMode === "draft" || !params.scheduledFor) {
    return;
  }

  const issues = params.accountSchedules?.length
    ? await getCredentialIssuesForSchedule({
        userId: params.userId,
        accountIds: params.accountIds,
        rows: params.accountSchedules,
        scheduledFor: params.scheduledFor,
      })
    : await getCredentialIssuesForPublishTime({
        accountIds: params.accountIds,
        publishAt: params.scheduledFor,
        userId: params.userId,
      });
  if (issues.length > 0) {
    const message = joinedValidationMessages(issues, " ");
    throw authoredError(new Error(canonicalMessage(message)), message);
  }
}

/**
 * Media the update leaves unreferenced, so it can be released from storage.
 *
 * `original` must be captured before ingestion or image fitting run: both
 * rewrite media URLs, and depending on whether they happen to copy rather than
 * mutate would make a replaced original undetectable.
 */
function getRemovedMedia(
  original: MediaFile[],
  newMedia: MediaFile[],
  newThread: ThreadSegment[] | undefined,
  newOverrides: AccountOverridesMap | undefined,
) {
  const keptUrls = new Set(
    [...newMedia, ...collectThreadMedia(newThread), ...collectOverrideMedia(newOverrides)].map((media) => media.url),
  );
  return original.filter((media) => !keptUrls.has(media.url));
}

/**
 * Applies `mergeThreadMedia` per account, so replacing the override map with
 * text-only MCP threads keeps images already attached to an account's thread.
 */
function mergeOverrideThreadMedia(
  replacement: AccountOverridesMap | undefined,
  current: AccountOverridesMap | undefined,
): AccountOverridesMap | undefined {
  if (!replacement) return undefined;
  return Object.fromEntries(
    Object.entries(replacement).map(([accountId, override]) => [
      accountId,
      override.thread === undefined
        ? override
        : { ...override, thread: mergeThreadMedia(override.thread, current?.[accountId]?.thread) },
    ]),
  );
}

async function assertFirstCommentAccess(userId: string, enabled?: boolean): Promise<void> {
  if (enabled && !(await hasFeature(userId, Feature.BIGBANG))) {
    throw new ForbiddenError(serverMessage("First comment is not enabled for this account."));
  }
}

export async function previewPost(
  userId: string,
  input: z.infer<typeof previewPostSchema>,
): Promise<PreviewPostOutput> {
  await assertFirstCommentAccess(userId, input.firstComment?.enabled);
  input = { ...input, accountIds: [...new Set(input.accountIds)] };
  const postingMode = input.postingMode ?? "now";
  const scheduledFor = postingMode === "schedule" ? resolveScheduledFor(input) : null;
  const mediaCount = input.media?.length ?? 0;
  const threadSegmentCount = input.thread?.length ?? 0;
  assertOverridesTargetAccounts(toAccountOverrides(input.accountOverrides), input.accountIds);
  await validateQuoteSource({
    userId,
    quotePostId: input.quotePostId,
    postingMode,
    scheduledFor,
  });
  const utm = await resolveCampaignUtm(userId, input.utm);
  const validation = await validatePost(userId, {
    imageFit: input.imageFit,
    message: input.message,
    accountIds: input.accountIds,
    accountOptions: input.accountOptions,
    media: input.media,
    thread: input.thread,
    accountOverrides: input.accountOverrides,
    utm: utm ?? undefined,
    firstComment: input.firstComment,
  });

  if (validation.accounts.length !== input.accountIds.length) {
    throw missingAccountsError(
      input.accountIds,
      validation.accounts.map((account) => account.accountId),
    );
  }

  return {
    kind: "preview" as const,
    message: input.message,
    postingMode,
    scheduledFor: scheduledFor?.toISOString() ?? null,
    quotePostId: input.quotePostId ?? null,
    firstComment: input.firstComment?.enabled ? normalizeFirstCommentSettings(input.firstComment) : null,
    mediaCount,
    accounts: validation.accounts.map((account) => ({
      accountId: account.accountId,
      platform: account.platform,
      username: account.username,
      displayName: account.displayName,
      profilePicture: account.profilePicture,
      placement: StoryPlacementSchema.safeParse(input.accountOptions?.[account.accountId]?.placement).data,
    })),
    ...(utm ? { utm } : {}),
    validation,
    summary: {
      accountCount: validation.summary.accountCount,
      mediaCount,
      threadSegmentCount,
      errorCount: validation.summary.errorCount,
      warningCount: validation.summary.warningCount,
    },
  };
}

export async function inspectPosts(
  actorId: string,
  input: z.infer<typeof inspectPostsSchema>,
  access: BigBangResultOptions & { teamWorkspacesEnabled?: boolean } = {},
) {
  const { teamWorkspacesEnabled } = access;
  if (input.workspaceId && input.nativeHistory === false)
    throw new Error("Workspace inspection requires native history.");
  const scope =
    input.nativeHistory || input.workspaceId
      ? await resolveMcpWorkspace({ userId: actorId, teamWorkspacesEnabled }, input.workspaceId)
      : undefined;
  const userId = scope?.userId ?? actorId;
  const engaged = scope ? await engagementPlatforms(userId, actorId) : [];
  // History imported from YouTube stays in the signed-in web app.
  const nativeScope = scope ? { ...scope, platforms: engaged.filter((platform) => platform !== "youtube") } : undefined;
  if (input.categoryId) await requireBigBangScheduling(userId);
  const bigBang = Boolean(access.bigBangEnabled || input.categoryId);
  const category = input.postId ? undefined : input.categoryId;
  if (nativeScope && input.status !== "posted" && input.status !== "all" && !input.postId)
    throw new Error("Tracked native posts are published posts. Use status posted.");
  const repository = new PostsModel(userId, { external: true });
  const accountMap = await getAccountMap(userId, nativeScope?.workspaceId);
  const noAccounts = accountMap.size === 0;
  // Saved posts name every destination. The channel itself stays in the web app.
  if (!nativeScope) {
    for (const account of await youtubeDestinations(userId)) accountMap.set(account.accountId, account);
  }
  const page = input.page ?? 1;
  const limit = input.limit ?? 10;
  const guidance: { connectAccountsUrl?: string } = noAccounts ? { connectAccountsUrl: getConnectAccountsUrl() } : {};

  if (input.postId) {
    const post = await repository.getPostById(input.postId, false, undefined, nativeScope);
    if (!post) {
      throw new Error(POST_NOT_FOUND_MESSAGE);
    }

    const posts = [mapManagedPost(post, accountMap, bigBang)];
    return {
      kind: "posts" as const,
      status: "single" as const,
      posts,
      pagination: null,
      summary: countStatuses(posts),
      ...guidance,
    };
  }

  const status = nativeScope ? "posted" : (input.status ?? "all");
  if (status !== "all") {
    const result = nativeScope
      ? await repository.getPublishedPosts({ page, limit }, false, nativeScope)
      : await getPostsForStatus(repository, status, { page, limit, category });
    const posts = result.data.map((post) => mapManagedPost(post, accountMap, bigBang));

    return {
      kind: "posts" as const,
      status,
      posts,
      pagination: result.pagination,
      summary: countStatuses(posts),
      ...guidance,
    };
  }

  const [drafts, scheduled, posted, failed] = await Promise.all([
    getPostsForStatus(repository, "drafts", { page: 1, limit, category }),
    getPostsForStatus(repository, "scheduled", { page: 1, limit, category }),
    getPostsForStatus(repository, "posted", { page: 1, limit, category }),
    getPostsForStatus(repository, "failed", { page: 1, limit, category }),
  ]);
  const posts = [...drafts.data, ...scheduled.data, ...posted.data, ...failed.data].map((post) =>
    mapManagedPost(post, accountMap, bigBang),
  );

  return {
    kind: "posts" as const,
    status: "all" as const,
    posts,
    pagination: null,
    summary: countStatuses(posts),
    ...guidance,
  };
}

export async function updateScheduledPost(
  userId: string,
  input: z.infer<typeof bigBangUpdateScheduledPostSchema>,
  access: BigBangResultOptions = {},
): Promise<z.infer<typeof bigBangUpdateScheduledPostOutputSchema>> {
  await assertFirstCommentAccess(userId, input.firstComment?.enabled);
  // Categories, per-account times and next-slot scheduling are BIGBANG-only.
  if (usesAdvancedScheduling(input)) await requireBigBangScheduling(userId);
  const bigBang = Boolean(access.bigBangEnabled || usesAdvancedScheduling(input));
  const hasChanges =
    input.message !== undefined ||
    input.accountIds !== undefined ||
    input.media !== undefined ||
    input.thread !== undefined ||
    input.accountOverrides !== undefined ||
    input.accountOptions !== undefined ||
    input.imageFit !== undefined ||
    input.postingMode !== undefined ||
    input.scheduledFor !== undefined ||
    input.categoryId !== undefined ||
    input.accountSchedules !== undefined ||
    input.quotePostId !== undefined ||
    input.utm !== undefined ||
    input.firstComment !== undefined;

  if (!hasChanges) {
    throw new Error(
      "Nothing to update — please specify what should change: the text, accounts, media, thread, or scheduled time.",
    );
  }

  const repository = new PostsModel(userId);
  const currentPost = await repository.getPostById(input.postId, true);
  if (!currentPost) {
    throw new Error(POST_NOT_FOUND_MESSAGE);
  }
  if (getTikTokPostRecovery(currentPost)) {
    const contentFields = [
      "message",
      "accountIds",
      "media",
      "thread",
      "accountOverrides",
      "accountOptions",
      "imageFit",
      "quotePostId",
      "categoryId",
      "accountSchedules",
      "firstComment",
      "utm",
    ] as const;
    if (
      input.scheduledFor &&
      input.postingMode !== "draft" &&
      contentFields.every((field) => input[field] === undefined)
    ) {
      const updated = await scheduleTikTokRetry(userId, input.postId, input.scheduledFor, input.expectedUpdatedAt);
      return {
        kind: "scheduled_post_update" as const,
        post: mapManagedPost(updated, await getAccountMap(userId), bigBang),
        summary: {
          updated: true,
          messageChanged: false,
          accountsChanged: false,
          mediaChanged: false,
          threadChanged: false,
          accountOverridesChanged: false,
          statusChanged: currentPost.status !== "scheduled",
          scheduledForChanged: true,
          quoteChanged: false,
          ...(bigBang && { categoryChanged: false, accountSchedulesChanged: false }),
          firstCommentChanged: false,
        },
      };
    }
    if (currentPost.status === "failed")
      throw new Error(
        "To recover this TikTok failure, provide only scheduledFor, postingMode='schedule', postId and expectedUpdatedAt. The existing content and successful destinations will be preserved.",
      );
  }
  const failedPlacements = Object.values(currentPost.accountResults ?? {})
    .flatMap((result) => result.placementResults ?? [])
    .filter((placement) => !placement.success);
  if (currentPost.status === "failed" && failedPlacements.length > 0) {
    const hasContentChanges = Object.keys(input).some(
      (key) => !["postId", "postingMode", "scheduledFor", "expectedUpdatedAt"].includes(key),
    );
    const retryAccountIds = currentPost.accountIds.filter((id) => !currentPost.accountResults?.[id]?.success);
    const canRetry =
      retryAccountIds.every((id) =>
        currentPost.accountResults?.[id]?.placementResults?.some((result) => !result.success),
      ) &&
      failedPlacements.every((placement) =>
        [
          "PREPARATION_ERROR",
          "INVALID_CONTENT",
          "PUBLISH_REJECTED",
          "LOCAL_RATE_LIMIT",
          "CREDENTIALS_ERROR",
          "RATE_LIMIT_ERROR",
        ].includes(placement.error ?? ""),
      );
    if (!canRetry || !input.scheduledFor || input.postingMode === "draft" || hasContentChanges) {
      throw new Error(
        "To retry confirmed Meta placement failures, use the original postId and provide scheduledFor, postingMode='schedule', and expectedUpdatedAt only. If any outcome is uncertain or you need to change the video, review the original post in SimplePost.",
      );
    }
    const updated = await executePostUpdate(
      userId,
      input.postId,
      {
        expectedUpdatedAt: input.expectedUpdatedAt ?? currentPost.updatedAt.toISOString(),
        message: currentPost.message,
        accountIds: retryAccountIds,
        accountOptions: currentPost.accountOptions,
        accountOverrides: currentPost.accountOverrides,
        media: currentPost.media,
        thread: currentPost.thread,
        postingMode: "schedule",
        scheduledFor: new Date(input.scheduledFor).toISOString(),
      },
      undefined,
      true,
    );
    if (!updated.post) throw new Error(POST_NOT_FOUND_MESSAGE);
    return {
      kind: "scheduled_post_update" as const,
      retryKind: "story" as const,
      post: mapManagedPost(updated.post, await getAccountMap(userId), bigBang),
      warnings: updated.warnings,
      summary: {
        updated: true,
        messageChanged: false,
        accountsChanged: false,
        mediaChanged: false,
        threadChanged: false,
        accountOverridesChanged: false,
        statusChanged: true,
        scheduledForChanged: true,
        quoteChanged: false,
        ...(bigBang && { categoryChanged: false, accountSchedulesChanged: false }),
        firstCommentChanged: false,
      },
    };
  }
  assertEditableManagedPost(currentPost);
  if (input.expectedUpdatedAt && input.expectedUpdatedAt !== currentPost.updatedAt.toISOString()) {
    throw new ConflictError(serverMessage("This post changed. Reload it before saving."));
  }

  const message = input.message ?? currentPost.message;
  const accountIds = [...new Set(input.accountIds ?? currentPost.accountIds)];
  if (
    input.accountOptions &&
    Object.values(currentPost.accountResults ?? {}).some((result) => result.placementResults?.length) &&
    videoPlacementsChanged(
      accountIds.filter((id) => currentPost.accountIds.includes(id)),
      currentPost.accountOptions,
      input.accountOptions,
    )
  ) {
    throw new Error("Retries use the original video placements.");
  }
  // Snapshot before anything can rewrite a URL, so replaced originals stay
  // identifiable for cleanup. Copied, because a rewrite in place would
  // otherwise change the very values being compared against.
  const originalMedia = collectMediaForCleanup(currentPost).map((item) => ({ ...item }));
  let media = input.media === undefined ? currentPost.media : input.media === null ? [] : toMediaFiles(input.media);
  let accountOptions = await resolveMcpAccountOptions(
    userId,
    accountIds,
    input.accountOptions ?? currentPost.accountOptions,
    media,
  );
  let thread =
    input.thread === undefined
      ? currentPost.thread
      : input.thread === null
        ? []
        : mergeThreadMedia(toThreadSegments(input.thread), currentPost.thread);
  let accountOverrides =
    input.accountOverrides === undefined
      ? currentPost.accountOverrides
      : input.accountOverrides === null
        ? {}
        : (mergeOverrideThreadMedia(toAccountOverrides(input.accountOverrides), currentPost.accountOverrides) ?? {});
  if (hasDocumentMedia({ media, thread, accountOverrides })) await requireBigBang(userId);
  assertOverridesTargetAccounts(input.accountOverrides ? accountOverrides : undefined, accountIds);
  const ingested = await ingestPostMedia(
    userId,
    { media, thread, accountOptions, accountOverrides },
    {
      onUploaded: async (url) => {
        await prisma.$transaction((tx) => queueStorageDeletion(tx, userId, url));
      },
    },
  );
  media = ingested.media ?? [];
  thread = ingested.thread;
  accountOptions = ingested.accountOptions;
  accountOverrides = ingested.accountOverrides;
  const threadForValidation = thread && thread.length > 0 ? thread : undefined;
  const currentPostingMode = currentPost.status === "draft" ? "draft" : "schedule";
  const targetPostingMode: "draft" | "schedule" =
    input.postingMode === "next_slot"
      ? "schedule"
      : (input.postingMode ?? (input.scheduledFor === undefined ? currentPostingMode : "schedule"));
  const plainScheduledFor = () =>
    targetPostingMode === "schedule" ? resolveUpdatedScheduledFor(input.scheduledFor, currentPost.scheduledFor) : null;
  // Staggered posts, per-account times and next-slot scheduling go through the
  // shared per-account planner; everything else keeps the single-time path.
  const advancedSchedule =
    usesAdvancedScheduling(input) ||
    input.accountSchedules !== undefined ||
    Boolean(currentPost.accountSchedules?.length)
      ? await planUpdatedPostSchedule({
          userId,
          postId: currentPost.id,
          accountIds,
          targetPostingMode,
          currentRows: currentPost.accountSchedules ?? [],
          attemptedAccountIds: Object.keys(currentPost.accountResults ?? {}),
          currentCategoryId: currentPost.categoryId ?? null,
          input,
          plainScheduledFor,
        })
      : undefined;
  const scheduledFor = advancedSchedule ? advancedSchedule.scheduledFor : plainScheduledFor();
  const scheduleWarnings =
    targetPostingMode === "schedule"
      ? await getScheduleWarnings(userId, latestPublishTime(advancedSchedule?.accountSchedules ?? [], scheduledFor))
      : [];
  const quotePostId = input.quotePostId === undefined ? currentPost.quotePostId : input.quotePostId;
  const firstCommentSettings =
    input.firstComment === undefined
      ? normalizeFirstCommentSettings({
          enabled: currentPost.firstCommentEnabled,
          text: currentPost.firstCommentText ?? "",
          delayMinutes: currentPost.firstCommentDelayMinutes,
        })
      : input.firstComment === null
        ? normalizeFirstCommentSettings({ enabled: false, text: "", delayMinutes: 0 })
        : normalizeFirstCommentSettings(input.firstComment);
  await validateQuoteSource({
    userId,
    quotePostId: quotePostId ?? undefined,
    postingMode: targetPostingMode,
    scheduledFor,
    currentPostId: input.postId,
  });

  // Validate the resolved SDK values rather than the MCP wire shapes: fitting
  // rewrites `media`, `thread` and `accountOptions` in place, and the wire
  // schemas cannot carry media IDs or `contentType`.
  const utm = await resolveCampaignUtm(userId, input.utm, currentPost.utm);
  const tagged = tagPostContent({ message, thread: threadForValidation, accountOverrides }, utm);
  const validation = await validateResolvedPost(userId, {
    checkAccountReadiness: targetPostingMode !== "draft",
    imageFit: input.imageFit,
    message: tagged.message,
    accountIds,
    accountOptions,
    accountOverrides: tagged.accountOverrides,
    media,
    thread: tagged.thread,
    firstComment: firstCommentSettings,
  });
  if (input.imageFit) keepFittedMedia({ thread: threadForValidation, accountOverrides }, tagged);

  if (validation.accounts.length !== accountIds.length) {
    throw missingAccountsError(
      accountIds,
      validation.accounts.map((account) => account.accountId),
    );
  }

  // Drafts save unconditionally here too; the returned `validation` is what
  // tells the user the draft is not publishable yet.
  if (targetPostingMode === "schedule" && !validation.isValid) {
    const errors = validation.accounts.flatMap((account) => account.errors);
    const errorMessages = joinedValidationMessages(errors);
    throw validationFailureError(
      serverMessage("Couldn't save these changes because the scheduled post would be invalid: {{errors}}", {
        errors: errorMessages,
      }),
      validation.imageFitHelp !== undefined,
      { accountIds, platforms: validation.platforms },
      validation.accounts.some(
        (account) => account.platform === "threads" && account.errors.some((issue) => issue.code === "text_too_long"),
      ),
    );
  }

  // Scheduling a draft is the point where it starts costing trial allowance,
  // and this tool is the one path that can do that without creating a post.
  const replacingSocialAccounts =
    currentPost.status === "scheduled"
      ? await prisma.connectedAccount.findMany({
          where: { userId, workspaceId: null, id: { in: currentPost.accountIds } },
          select: { platform: true },
        })
      : [];

  await assertCredentialsReadyForPublish({
    accountIds,
    postingMode: targetPostingMode,
    scheduledFor,
    userId,
    accountSchedules: advancedSchedule?.accountSchedules,
  });

  const updates: Partial<SocialPost> & { tiktokRetryApproved?: boolean } = {
    tiktokRetryApproved:
      targetPostingMode === "schedule" &&
      input.scheduledFor !== undefined &&
      Boolean(getTikTokPostRecovery(currentPost)),
  };
  if (input.message !== undefined) updates.message = message;
  if (input.accountIds !== undefined) updates.accountIds = accountIds;
  if (accountOptions !== undefined) updates.accountOptions = accountOptions;
  if (accountOverrides !== undefined) updates.accountOverrides = accountOverrides;
  // Persist the exact owned URLs and measured metadata that were validated,
  // even when this edit only changes timing. This also upgrades legacy drafts
  // that still reference external media before they can be scheduled.
  updates.media = media;
  updates.thread = thread ?? [];
  if (targetPostingMode !== currentPostingMode)
    updates.status = targetPostingMode === "schedule" ? "scheduled" : "draft";
  if (
    input.scheduledFor !== undefined ||
    targetPostingMode !== currentPostingMode ||
    advancedSchedule?.touched ||
    advancedSchedule?.writeScheduledFor
  )
    updates.scheduledFor = scheduledFor;
  if (input.quotePostId !== undefined) updates.quotePostId = quotePostId;
  if (input.categoryId !== undefined) updates.categoryId = input.categoryId;
  if (advancedSchedule?.accountSchedules !== undefined) updates.accountSchedules = advancedSchedule.accountSchedules;
  if (input.utm !== undefined) updates.utm = utm;
  if (input.firstComment !== undefined) {
    updates.firstCommentEnabled = firstCommentSettings.enabled;
    updates.firstCommentText = firstCommentSettings.enabled ? firstCommentSettings.text.trim() : null;
    updates.firstCommentDelayMinutes = firstCommentSettings.delayMinutes;
    updates.firstCommentDueAt = null;
    updates.firstCommentStatus = "not_applicable";
    updates.firstCommentedAt = null;
    updates.firstCommentResults = null;
    updates.firstCommentErrorMessage = null;
    updates.firstCommentErrorDetails = null;
  }

  const updatedPost = await prisma.$transaction(async (tx) => {
    await lockUserForQuota(tx, userId);
    await assertCanCreatePost(userId, tx, {
      action: `mcp_update_${targetPostingMode}_post`,
      postId: currentPost.id,
      socialAccounts: validation.accounts.map((account) => ({
        connectedAccountId: account.accountId,
        platform: account.platform,
        accountLabel: account.username ?? account.displayName ?? account.accountId,
      })),
      replacingSocialAccounts,
      threadSegments: longestThreadLength(accountIds, threadForValidation, accountOverrides),
      isDraft: targetPostingMode === "draft",
      isExistingPostUpdate: currentPost.status !== "draft",
    });
    return repository.updatePost(
      input.postId,
      updates,
      {
        status: currentPost.status,
        updatedAt: currentPost.updatedAt,
      },
      tx,
    );
  });

  // Fitting replaces originals with derivatives, so it orphans objects too.
  if (
    input.media !== undefined ||
    input.thread !== undefined ||
    input.accountOverrides !== undefined ||
    input.imageFit
  ) {
    const removedMedia = getRemovedMedia(originalMedia, media, thread ?? undefined, accountOverrides);
    if (removedMedia.length > 0) {
      await deleteMediaFiles(userId, removedMedia);
    }
  }

  const accountMap = await getAccountMap(userId);
  return {
    kind: "scheduled_post_update" as const,
    post: mapManagedPost(updatedPost, accountMap, bigBang),
    validation,
    warnings: scheduleWarnings,
    ...(advancedSchedule?.nextSlot && {
      nextSlot: nextSlotOutput(advancedSchedule.nextSlot.timeZone, advancedSchedule.nextSlot.results),
    }),
    summary: {
      updated: true,
      messageChanged: input.message !== undefined,
      accountsChanged: input.accountIds !== undefined,
      mediaChanged: input.media !== undefined || input.imageFit !== undefined,
      threadChanged: input.thread !== undefined || (input.imageFit !== undefined && (thread?.length ?? 0) > 0),
      accountOverridesChanged: input.accountOverrides !== undefined,
      statusChanged: targetPostingMode !== currentPostingMode,
      scheduledForChanged:
        input.scheduledFor !== undefined ||
        targetPostingMode !== currentPostingMode ||
        Boolean(advancedSchedule?.touched),
      quoteChanged: input.quotePostId !== undefined,
      ...(bigBang && {
        categoryChanged: input.categoryId !== undefined,
        accountSchedulesChanged: advancedSchedule?.accountSchedules !== undefined,
      }),
      firstCommentChanged: input.firstComment !== undefined,
    },
  };
}

export async function discardScheduledPost(
  userId: string,
  input: z.infer<typeof discardScheduledPostSchema>,
  access: BigBangResultOptions = {},
) {
  const repository = new PostsModel(userId);
  const post = await repository.getPostById(input.postId, true);
  if (!post) {
    throw new Error(POST_NOT_FOUND_MESSAGE);
  }
  assertEditableManagedPost(post);
  await assertNoUnresolvedQuotes(userId, input.postId);

  const accountMap = await getAccountMap(userId);
  const mappedPost = mapManagedPost(post, accountMap, access.bigBangEnabled);
  const media = collectMediaForCleanup(post);

  if (input.expectedUpdatedAt && input.expectedUpdatedAt !== post.updatedAt.toISOString()) {
    throw new ConflictError(serverMessage("This post changed. Reload it before discarding."));
  }
  await repository.deletePost(input.postId, post.updatedAt);
  if (media.length > 0) {
    await deleteMediaFiles(userId, media);
  }

  return {
    kind: "scheduled_post_discard" as const,
    post: mappedPost,
    summary: {
      discarded: true,
      deletedMediaCount: media.length,
    },
  };
}

type PostToAccountsResults = Awaited<ReturnType<typeof postToAccounts>>;

function mapThreadResultsForMcp(segments: PostToAccountsResults[number]["threadResults"]) {
  return segments?.map((s) => ({
    index: s.index,
    success: s.success,
    parentPostId: s.parentPostId,
    replyVerification: s.replyVerification,
    postId: s.postId,
    postUrl: s.postUrl,
    error: s.error,
    message: s.message,
  }));
}

function mapPostingResultsForMcp(
  results: PostToAccountsResults,
  retryScheduled: boolean,
): z.infer<typeof postingResultSchema>[] {
  return results.map((r) => ({
    accountId: r.accountId,
    platform: r.platform,
    success: r.success,
    error: r.error,
    message: r.message,
    recovery:
      retryScheduled && r.platform === "threads" && getThreadsVideoProcessing(r.details)
        ? {
            code: "threads_video_processing",
            title: "Waiting for Threads to process the video",
            message: "SimplePost will check the same Threads container again automatically.",
            state: "waiting",
            automaticRetry: true,
            canScheduleRetry: false,
            actions: [],
            tool: "inspect_posts",
            instructions: "Inspect this post for the final outcome. The existing post is already queued.",
          }
        : retryScheduled && isMetaMediaRetry(r)
          ? {
              code: "meta_media_retry",
              title: "Media retry scheduled",
              message: "SimplePost will retry this destination automatically.",
              state: "waiting",
              automaticRetry: true,
              canScheduleRetry: false,
              actions: [],
              tool: "inspect_posts",
              instructions: "Inspect this post for the final outcome. Do not resubmit it.",
            }
          : recoveryForResult(r, retryScheduled),
    postUrl: r.postUrl,
    parentPostId: r.parentPostId,
    replyVerification: r.replyVerification,
    postId: r.postId,
    placementResults: r.placementResults,
    threadResults: mapThreadResultsForMcp(r.threadResults),
  }));
}

async function getScheduleWarnings(userId: string, scheduledFor: Date | string | null | undefined) {
  if (!scheduledFor) return [];
  const warning = getTrialExpiryScheduleWarning(await getBillingStatus(userId), scheduledFor);
  return warning ? [warning] : [];
}

function buildReplayResponse(
  post: SocialPost,
  input: CreatePostInput,
  warnings: z.infer<typeof scheduleWarningSchema>[],
  bigBang?: { platformByAccount: ReadonlyMap<string, string> },
) {
  const accountResults = Object.values(post.accountResults ?? {});
  const successCount = accountResults.filter((result) => result.success).length;
  const failureCount = accountResults.filter((result) => !result.success).length;

  return {
    kind: "post" as const,
    message: post.message,
    postingMode: input.postingMode === "next_slot" ? ("schedule" as const) : (input.postingMode ?? "now"),
    mediaCount: post.media.length,
    post: mapPost(post, bigBang),
    postingResults: accountResults.map((result) => ({
      accountId: result.accountId,
      platform: result.platform,
      success: result.success,
      error: result.error,
      message: result.message,
      postUrl: result.postUrl,
      parentPostId: result.parentPostId,
      replyVerification: result.replyVerification,
      postId: result.postId,
      placementResults: result.placementResults,
      threadResults: mapThreadResultsForMcp(post.threadResults?.[result.accountId]),
    })),
    warnings,
    summary: {
      accountCount: post.accountIds.length,
      mediaCount: post.media.length,
      threadSegmentCount: post.thread?.length ?? 0,
      successCount,
      failureCount,
      scheduledCount: post.status === "scheduled" ? 1 : 0,
      draftCount: post.status === "draft" ? 1 : 0,
      overallSuccess: successCount > 0 && failureCount === 0,
      replayed: true,
    },
  };
}

export async function createPost(
  userId: string,
  input: CreatePostInput,
  repost?: RepostSettings,
  access: BigBangResultOptions = {},
): Promise<z.infer<typeof bigBangCreatePostOutputSchema>> {
  await assertFirstCommentAccess(userId, input.firstComment?.enabled);
  input = { ...input, accountIds: [...new Set(input.accountIds)] };
  // Categories, per-account times and next-slot scheduling are BIGBANG-only.
  const advanced = usesAdvancedScheduling(input);
  if (advanced) await requireBigBangScheduling(userId);
  const bigBangOutput = access.bigBangEnabled || advanced;
  const repository = new PostsModel(userId);

  // Idempotent creation: a retried call with the same key returns the
  // originally created post instead of creating (and publishing) again.
  if (input.idempotencyKey) {
    const existing = await prisma.post.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey: input.idempotencyKey } },
      select: { id: true },
    });
    if (existing) {
      const existingPost = await repository.getPostById(existing.id, true);
      if (existingPost) {
        return buildReplayResponse(
          existingPost,
          input,
          await getScheduleWarnings(userId, existingPost.scheduledFor),
          bigBangOutput ? { platformByAccount: await platformsByAccount(userId, existingPost.accountIds) } : undefined,
        );
      }
    }
  }

  input = {
    ...input,
    accountOptions: await resolveMcpAccountOptions(userId, input.accountIds, input.accountOptions, input.media),
  };

  const advancedSchedule: PlannedPostSchedule | undefined = advanced
    ? await planNewPostSchedule(userId, input)
    : undefined;
  const postingMode =
    advancedSchedule?.postingMode ?? (input.postingMode as "now" | "schedule" | "draft" | undefined) ?? "now";
  const accountSchedules = advancedSchedule?.accountSchedules ?? [];
  const categoryId = advancedSchedule?.categoryId ?? null;
  const scheduledFor =
    advancedSchedule && (input.postingMode === "next_slot" || input.accountSchedules?.length)
      ? advancedSchedule.scheduledFor
      : resolveScheduledFor({ postingMode, scheduledFor: input.scheduledFor });
  const scheduleWarnings =
    postingMode === "schedule"
      ? await getScheduleWarnings(userId, latestPublishTime(accountSchedules, scheduledFor))
      : [];
  let mediaFiles = toMediaFiles(input.media);
  const threadSegments = toThreadSegments(input.thread);
  let threadForPersistence = threadSegments.length > 0 ? threadSegments : undefined;
  const threadSegmentCount = threadSegments.length;
  let accountOverrides = toAccountOverrides(input.accountOverrides);
  if (hasDocumentMedia({ media: mediaFiles, thread: threadForPersistence, accountOverrides })) {
    await requireBigBang(userId);
  }
  assertOverridesTargetAccounts(accountOverrides, input.accountIds);
  const repostSettings = await resolvePostRepostSettings(userId, repost);
  const firstCommentSettings = normalizeFirstCommentSettings(input.firstComment);
  const quoteSource = await validateQuoteSource({
    userId,
    quotePostId: input.quotePostId,
    postingMode,
    scheduledFor,
  });

  const ingested = await ingestPostMedia(
    userId,
    {
      media: mediaFiles,
      thread: threadForPersistence,
      accountOptions: input.accountOptions,
      accountOverrides,
    },
    {
      onUploaded: async (url) => {
        await prisma.$transaction((tx) => queueStorageDeletion(tx, userId, url));
      },
    },
  );
  mediaFiles = ingested.media ?? [];
  threadForPersistence = ingested.thread;
  accountOverrides = ingested.accountOverrides;
  input = { ...input, accountOptions: ingested.accountOptions };

  const utm = await resolveCampaignUtm(userId, input.utm);
  const tagged = tagPostContent({ message: input.message, thread: threadForPersistence, accountOverrides }, utm);
  // Validate content
  const validation = await validatePostForAccounts({
    checkAccountReadiness: postingMode !== "draft",
    imageFit: input.imageFit,
    userId,
    message: tagged.message,
    media: mediaFiles,
    accountIds: input.accountIds,
    accountOptions: input.accountOptions,
    accountOverrides: tagged.accountOverrides,
    thread: tagged.thread,
    firstComment: firstCommentSettings,
  });
  if (input.imageFit) keepFittedMedia({ thread: threadForPersistence, accountOverrides }, tagged);

  if (validation.accounts.length !== input.accountIds.length) {
    throw missingAccountsError(
      input.accountIds,
      validation.accounts.map((account) => account.id),
    );
  }

  const fittableImageIssues = [...validation.summary.errors, ...(validation.summary.warnings ?? [])].filter((issue) =>
    canFitImageIssue(issue),
  );
  const canOfferImageFitting = fittableImageIssues.length > 0 && (await hasFeature(userId, Feature.IMAGE_FITTING));

  // A draft is a save point for work in progress, so platform content rules
  // never block one: the caller gets the whole validation back instead and
  // reports what must be fixed before the post can go out. Structural failures
  // — unknown account, media that could not be imported, quota — still throw.
  if (postingMode !== "draft" && !validation.summary.isValid) {
    const errorMessages = joinedValidationMessages(validation.summary.errors);
    throw validationFailureError(
      postingMode === "schedule"
        ? serverMessage("The post can't be scheduled because it failed validation: {{errors}}", {
            errors: errorMessages,
          })
        : serverMessage("The post can't be published because it failed validation: {{errors}}", {
            errors: errorMessages,
          }),
      canOfferImageFitting,
      { accountIds: input.accountIds, platforms: validation.platforms },
      validation.summary.errors.some((issue) => issue.platform === "threads" && issue.code === "text_too_long"),
    );
  }

  const bigBang = bigBangOutput
    ? { platformByAccount: new Map(validation.accounts.map((account) => [account.id, account.platform])) }
    : undefined;
  const nextSlotResult = advancedSchedule?.nextSlot
    ? { nextSlot: nextSlotOutput(advancedSchedule.nextSlot.timeZone, advancedSchedule.nextSlot.results) }
    : {};
  const mcpValidation = await toMcpValidationResult(
    userId,
    {
      imageFit: input.imageFit,
      message: input.message,
      accountOptions: input.accountOptions,
      media: mediaFiles,
    },
    validation,
  );

  await assertCredentialsReadyForPublish({
    accountIds: input.accountIds,
    postingMode,
    scheduledFor,
    userId,
    accountSchedules,
  });

  // Serialize the quota check and insert for this user. Recheck the
  // idempotency key under the same lock so a concurrent retry returns the
  // winner even if that post consumed the final quota slot.
  let post: SocialPost;
  try {
    const creation = await prisma.$transaction(async (tx) => {
      await lockUserForQuota(tx, userId);

      if (input.idempotencyKey) {
        const existing = await tx.post.findUnique({
          where: { userId_idempotencyKey: { userId, idempotencyKey: input.idempotencyKey } },
          select: { id: true },
        });
        if (existing) return { replayedPostId: existing.id } as const;
      }

      await assertCanCreatePost(userId, tx, {
        action: `mcp_create_${postingMode}_post`,
        socialAccounts: toBillingSocialAccounts(validation.accounts),
        threadSegments: longestThreadLength(input.accountIds, threadForPersistence, accountOverrides),
        isDraft: postingMode === "draft",
      });
      const createdPost = await repository.createPost(
        {
          message: input.message,
          accountIds: input.accountIds,
          accountOptions: input.accountOptions,
          accountOverrides,
          media: mediaFiles,
          scheduledFor,
          status: postingMode === "now" ? "pending" : postingMode === "schedule" ? "scheduled" : "draft",
          repostEnabled: repostSettings.enabled,
          repostDelayHours: repostSettings.delayHours,
          repostStatus: "not_applicable",
          repostDueAt: null,
          firstCommentEnabled: firstCommentSettings.enabled,
          firstCommentText: firstCommentSettings.enabled ? firstCommentSettings.text.trim() : null,
          firstCommentDelayMinutes: firstCommentSettings.delayMinutes,
          firstCommentStatus: "not_applicable",
          firstCommentDueAt: null,
          thread: threadForPersistence,
          quotePostId: input.quotePostId,
          idempotencyKey: input.idempotencyKey,
          ...(categoryId ? { categoryId } : {}),
          ...(accountSchedules.length > 0 ? { accountSchedules } : {}),
          utm,
        },
        userId,
        tx,
      );
      return { post: createdPost } as const;
    });

    if ("replayedPostId" in creation) {
      const existingPost = await repository.getPostById(creation.replayedPostId!, true);
      if (existingPost) return buildReplayResponse(existingPost, input, scheduleWarnings, bigBang);
      throw new Error("The idempotent post could not be loaded after creation");
    }

    post = creation.post;
    await recordPostStep(userId, postStepForMode(postingMode), "chat");
  } catch (createError) {
    // A concurrent call with the same idempotency key won the insert: return
    // the winner's post.
    if (
      input.idempotencyKey &&
      createError instanceof Prisma.PrismaClientKnownRequestError &&
      createError.code === "P2002"
    ) {
      const existing = await prisma.post.findUnique({
        where: { userId_idempotencyKey: { userId, idempotencyKey: input.idempotencyKey } },
        select: { id: true },
      });
      const existingPost = existing ? await repository.getPostById(existing.id, true) : null;
      if (existingPost) {
        return buildReplayResponse(existingPost, input, scheduleWarnings, bigBang);
      }
    }
    throw createError;
  }

  // If posting now, dispatch immediately
  if (postingMode === "now") {
    try {
      const quoteTargets = quoteSource ? buildQuoteTargets(quoteSource, validation.accounts) : undefined;
      const results = await postToAccounts(
        userId,
        tagged.message,
        mediaFiles,
        input.accountIds,
        input.accountOptions,
        tagged.accountOverrides,
        tagged.thread,
        quoteTargets,
        undefined,
        { postId: post.id, source: "mcp" },
      );
      const summary = getPostingSummary(results);

      const threadResultsByAccount: Record<string, NonNullable<(typeof results)[0]["threadResults"]>> = {};
      for (const r of results) {
        if (r.threadResults) threadResultsByAccount[r.accountId] = r.threadResults;
      }
      const hasThreadResults = Object.keys(threadResultsByAccount).length > 0;
      const accountResults = sanitizeForJson(toAccountResultsMap(results)) as AccountResultsMap;

      const deferred = await deferPostRetry(
        post.id,
        results,
        accountResults,
        threadResultsByAccount,
        false,
        undefined,
        { report: { userId, source: "mcp", accounts: validation.accounts } },
      );
      if (deferred) {
        // The original record is queued; no failure webhook is emitted.
      } else if (summary.overallSuccess) {
        const publishedAt = new Date();
        const repostState = buildPublishedRepostState({
          enabled: repostSettings.enabled,
          delayHours: repostSettings.delayHours,
          accountResults,
          publishedAt,
        });
        const firstCommentState = buildPublishedFirstCommentState({
          enabled: firstCommentSettings.enabled,
          text: firstCommentSettings.text,
          delayMinutes: firstCommentSettings.delayMinutes,
          accountResults,
          accounts: validation.accounts,
          accountOptions: input.accountOptions,
          publishedAt,
        });
        await repository.updatePost(post.id, {
          status: "published",
          publishedAt,
          threadResults: hasThreadResults ? threadResultsByAccount : undefined,
          accountResults,
          repostDueAt: repostState.repostDueAt,
          repostStatus: repostState.repostStatus,
          repostResults: null,
          repostErrorMessage: null,
          repostErrorDetails: null,
          firstCommentDueAt: firstCommentState.firstCommentDueAt,
          firstCommentStatus: firstCommentState.firstCommentStatus,
          firstCommentResults: null,
          firstCommentErrorMessage: null,
          firstCommentErrorDetails: null,
        });
        if (firstCommentState.shouldDispatchImmediately) {
          await executeImmediateFirstComment({
            postId: post.id,
            userId,
            text: firstCommentSettings.text,
            accounts: validation.accounts,
            accountResults,
            accountOptions: input.accountOptions,
            observability: { source: "mcp" },
          });
        }
        await dispatchPostWebhooks(userId, "post.published", {
          id: post.id,
          status: "published",
          message: input.message,
          publishedAt: publishedAt.toISOString(),
          accountResults,
        });
      } else {
        const failedResults = results.filter((r) => !r.success);
        const errorMessage =
          failedResults.length === 1
            ? failedResults[0].message || failedResults[0].error || "Unknown error"
            : `Failed on ${failedResults.length} platform(s)`;
        const errorDetails = sanitizeForJson({
          failedPlatforms: failedResults.map((r) => ({
            accountId: r.accountId,
            platform: r.platform,
            error: r.error,
            message: r.message,
            threadResults: r.threadResults,
            details: r.details,
          })),
        }) as Record<string, unknown>;

        await repository.updatePost(post.id, {
          status: "failed",
          errorMessage,
          errorDetails,
          threadResults: hasThreadResults ? threadResultsByAccount : undefined,
          accountResults,
          repostDueAt: null,
          repostStatus: "not_applicable",
          firstCommentDueAt: null,
          firstCommentStatus: "not_applicable",
        });
        await dispatchPostWebhooks(userId, "post.failed", {
          id: post.id,
          status: "failed",
          message: input.message,
          errorMessage,
          accountResults,
        });
      }

      const updatedPost = await repository.getPostById(post.id, true);
      const sanitizedResults = mapPostingResultsForMcp(results, deferred);

      return {
        kind: "post" as const,
        message: input.message,
        postingMode,
        mediaCount: mediaFiles.length,
        post: mapPost(updatedPost ?? post, bigBang),
        ...nextSlotResult,
        validation: mcpValidation,
        postingResults: sanitizedResults,
        warnings: [],
        summary: {
          accountCount: input.accountIds.length,
          mediaCount: mediaFiles.length,
          threadSegmentCount,
          successCount: summary.successCount,
          failureCount: summary.failureCount,
          scheduledCount: deferred ? 1 : 0,
          draftCount: 0,
          overallSuccess: summary.overallSuccess,
        },
      };
    } catch (postingError) {
      const errorMessage = postingError instanceof Error ? postingError.message : "Unknown error during posting";
      await repository.updatePost(post.id, {
        status: "failed",
        errorMessage,
        repostDueAt: null,
        repostStatus: "not_applicable",
        firstCommentDueAt: null,
        firstCommentStatus: "not_applicable",
      });
      throw new Error(`Something went wrong while publishing the post: ${errorMessage}`);
    }
  }

  return {
    kind: "post" as const,
    message: input.message,
    postingMode,
    mediaCount: mediaFiles.length,
    post: mapPost(post, bigBang),
    ...nextSlotResult,
    validation: mcpValidation,
    imageFitHelp: canOfferImageFitting
      ? fittableImageIssues.map((issue) => `${issue.platform}: ${validationMessage(issue)}`).join(" ") +
        " " +
        serverT(IMAGE_FIT_HELP)
      : undefined,
    postingResults: [],
    warnings: scheduleWarnings,
    summary: {
      accountCount: input.accountIds.length,
      mediaCount: mediaFiles.length,
      threadSegmentCount,
      successCount: 0,
      failureCount: 0,
      scheduledCount: postingMode === "schedule" ? input.accountIds.length : 0,
      draftCount: postingMode === "draft" ? input.accountIds.length : 0,
      overallSuccess: true,
    },
  };
}
