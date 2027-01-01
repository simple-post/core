import { Feature, Prisma } from "@prisma/client";
import { isThreadCapable } from "@simple-post/sdk";
import { mapPlatformName } from "@simple-post/sdk/platform-names";

import { assertActiveSubscription, toBillingSocialAccounts } from "@/lib/billing/subscriptions";
import { isSocialPlatformEnabled } from "@/lib/config";
import { hasFeature } from "@/lib/features";
import { executeImmediateFirstComment } from "@/lib/first-comment/dispatch";
import { summarizeFirstCommentOutcome } from "@/lib/first-comment/results";
import { buildPublishedFirstCommentState } from "@/lib/first-comment/settings";
import { buildFirstCommentTargets } from "@/lib/first-comment/targets";
import { serverMessage } from "@/lib/i18n/server";
import { tagPostContent } from "@/lib/link-utm/apply";
import { normalizeLinkUtm } from "@/lib/link-utm/schema";
import { createLogger, serializeError } from "@/lib/logger";
import { dispatchBillingNotifications } from "@/lib/notifications/billing-notifications";
import { dispatchDisconnectNotifications } from "@/lib/notifications/disconnect-notifications";
import { refreshExpiringConnectedAccounts } from "@/lib/oauth/credential-health";
import { recordSchedulerQueueLag, withScheduledDispatch } from "@/lib/observability/telemetry";
import {
  commentOnAccounts,
  postToAccounts,
  getPostingSummary,
  repostToAccounts,
  type PostingResult,
} from "@/lib/posting";
import { getSucceededAccountIds, mergeAccountResults } from "@/lib/posting/account-results";
import {
  dueStaggeredAccountIds,
  effectiveScheduleRows,
  isStaggered,
  nextStaggeredScheduledFor,
  type AccountScheduleRow,
} from "@/lib/posting/account-schedules";
import {
  deferPostRetry,
  getDeferredAccountIds,
  getDeferredAccountTimes,
  mergeDeferredFailures,
  retryAccountFields,
} from "@/lib/posting/defer-post-retry";
import { SCHEDULED_PREFLIGHT_VALIDATION_FAILED } from "@/lib/posting/scheduled-preflight-failure";
import { pausedTikTokResults } from "@/lib/posting/tiktok-pause";
import { prisma } from "@/lib/prisma";
import { buildQuoteTargets, hasSuccessfulQuoteSourceResult } from "@/lib/quote/targets";
import { summarizeRepostOutcome } from "@/lib/repost/results";
import { buildPublishedRepostState } from "@/lib/repost/settings";
import { buildRepostTargets } from "@/lib/repost/targets";
import { apiErrorLogPayload, PaymentRequiredError, ValidationError, sanitizeForJson } from "@/lib/utils/errors";
import { collectUnusedStorage } from "@/lib/utils/storage-lifecycle";
import { validatePostForAccounts } from "@/lib/validation/sdk-validation";
import { dispatchPostWebhooks } from "@/lib/webhooks";
import type { Snapshot } from "@/lib/workspaces/contracts";
import type { AccountOptionsMap, AccountOverridesMap, AccountResultsMap, MediaFile } from "@/types";

import type { ThreadSegment } from "@simple-post/sdk";

const log = createLogger("scheduled-dispatcher");

const MAX_POSTS_PER_RUN = 100;

const ACCOUNTS_NO_LONGER_EXIST = "One or more accounts for this scheduled post no longer exist.";

// A post stuck in "pending" longer than this is considered abandoned (the
// process that claimed it crashed or was killed mid-publish) and is failed
// out so the user sees an actionable error instead of a silently stuck post.
// Must comfortably exceed the longest legitimate publish (large video uploads
// can run several minutes per platform).
const STALE_PENDING_MINUTES = 30;

const DEFAULT_RATE_LIMIT: PlatformRateLimit = {
  maxPosts: 15,
  intervalMinutes: 1,
};

const PLATFORM_RATE_LIMITS: Record<string, PlatformRateLimit> = {
  x: { maxPosts: 15, intervalMinutes: 1 },
  twitter: { maxPosts: 15, intervalMinutes: 1 },
  instagram: { maxPosts: 15, intervalMinutes: 1 },
  facebook: { maxPosts: 15, intervalMinutes: 1 },
  youtube: { maxPosts: 15, intervalMinutes: 1 },
  tiktok: { maxPosts: 15, intervalMinutes: 1 },
  threads: { maxPosts: 15, intervalMinutes: 1 },
  linkedin: { maxPosts: 15, intervalMinutes: 1 },
  bluesky: { maxPosts: 15, intervalMinutes: 1 },
  pinterest: { maxPosts: 15, intervalMinutes: 1 },
  telegram: { maxPosts: 15, intervalMinutes: 1 },
  forem: { maxPosts: 10, intervalMinutes: 1 },
};

interface PlatformRateLimit {
  maxPosts: number;
  intervalMinutes: number;
}

interface DispatchPlatformSummary {
  platform: string;
  sent: number;
  availableSlots: number;
  queued: number;
  rateLimit: PlatformRateLimit;
}

interface DispatchPostResult {
  postId: string;
  success: boolean;
  status: "published" | "failed" | "scheduled" | "blocked";
  errorMessage?: string;
}

interface DuePost {
  id: string;
  tiktokRetryApproved?: boolean;
  updatedAt: Date;
  userId: string;
  message: string;
  accountOptions: unknown;
  accountOverrides: unknown;
  thread: ThreadSegment[] | null;
  accountResults: unknown;
  errorDetails?: unknown;
  threadResults?: unknown;
  repostEnabled: boolean;
  repostDelayHours: number;
  firstCommentEnabled?: boolean;
  firstCommentText?: string | null;
  firstCommentDelayMinutes?: number;
  quotePostId: string | null;
  linkUtm?: unknown;
  scheduledFor: Date;
  // Per-account publish times; non-empty only for staggered posts.
  accountSchedules?: AccountScheduleRow[];
  quotePost: { status: string } | null;
  // Team deliveries are linked to their workspace only through the approved
  // review; Personal posts have no review and validate in the Personal scope.
  workspaceReview?: { snapshot?: unknown; post: { workspaceId: string } } | null;
  user?: { email: string; name: string };
  media: MediaFile[];
  accounts: Array<{
    id: string;
    platform: string;
    platformAccountId: string;
    username: string | null;
    displayName: string | null;
    scope?: string | null;
  }>;
}

interface DueRepostPost {
  id: string;
  updatedAt: Date;
  userId: string;
  message: string;
  accountOptions: unknown;
  accountResults: unknown;
  repostDelayHours: number;
  repostDueAt: Date | null;
  user?: { email: string; name: string };
  accounts: Array<{
    id: string;
    platform: string;
    platformAccountId: string;
    username: string | null;
    displayName: string | null;
  }>;
}

interface DueFirstCommentPost {
  id: string;
  updatedAt: Date;
  userId: string;
  message: string;
  accountOptions: unknown;
  accountResults: unknown;
  firstCommentText: string | null;
  firstCommentDelayMinutes: number;
  firstCommentDueAt: Date | null;
  user?: { email: string; name: string };
  accounts: Array<{
    id: string;
    platform: string;
    platformAccountId: string;
    username: string | null;
    displayName: string | null;
    scope?: string | null;
  }>;
}

/**
 * Keeps the database's scheduled-time order while ensuring a due source is
 * always handled before another due post that quotes it. The validation layer
 * prevents cycles; if corrupted data contains one, the remaining posts retain
 * their original order and are deferred by the dependency checks below.
 */
function orderPostsByQuoteDependencies(posts: DuePost[]): DuePost[] {
  const remaining = [...posts];
  const remainingIds = new Set(remaining.map((post) => post.id));
  const ordered: DuePost[] = [];

  while (remaining.length > 0) {
    const readyIndex = remaining.findIndex((post) => !post.quotePostId || !remainingIds.has(post.quotePostId));
    if (readyIndex === -1) {
      ordered.push(...remaining);
      break;
    }

    const [ready] = remaining.splice(readyIndex, 1);
    remainingIds.delete(ready.id);
    ordered.push(ready);
  }

  return ordered;
}

export interface DispatchDuePostsResult {
  startedAt: string;
  finishedAt: string;
  processedPosts: number;
  publishedPosts: number;
  failedPosts: number;
  blockedPosts: number;
  skippedPosts: number;
  staleRecoveredPosts: number;
  processedReposts: number;
  completedReposts: number;
  failedReposts: number;
  blockedReposts: number;
  skippedReposts: number;
  staleRecoveredReposts: number;
  processedFirstComments: number;
  completedFirstComments: number;
  failedFirstComments: number;
  blockedFirstComments: number;
  skippedFirstComments: number;
  staleRecoveredFirstComments: number;
  credentialRefresh: {
    checked: number;
    refreshed: number;
    failed: number;
    skipped: number;
  };
  platformSummary: DispatchPlatformSummary[];
  postResults: DispatchPostResult[];
  repostResults: DispatchPostResult[];
  firstCommentResults: DispatchPostResult[];
}

/**
 * Fails out posts stuck in "pending" (claimed by a dispatch run or an
 * immediate-post request that died before recording a result). Without this
 * sweep such posts are invisible to the dispatcher forever.
 */
async function recoverStalePendingPosts(): Promise<number> {
  const cutoff = new Date(Date.now() - STALE_PENDING_MINUTES * 60 * 1000);
  const errorMessage = "Publishing was interrupted before completion. Reschedule the post to try again.";

  const stalePosts = await prisma.post.findMany({
    where: {
      status: "pending",
      updatedAt: { lt: cutoff },
    },
    select: { id: true, userId: true, message: true },
  });

  if (stalePosts.length === 0) {
    return 0;
  }

  const recovered = await Promise.all(
    stalePosts.map(async (post) => {
      const { count } = await prisma.post.updateMany({
        where: { id: post.id, status: "pending", updatedAt: { lt: cutoff } },
        data: { status: "failed", errorMessage },
      });
      if (count === 1) {
        await dispatchPostWebhooks(post.userId, "post.failed", {
          id: post.id,
          status: "failed",
          message: post.message,
          errorMessage,
        });
      }
      return count;
    }),
  );
  const count = recovered.reduce((total, value) => total + value, 0);
  log.warn({ count, staleMinutes: STALE_PENDING_MINUTES }, "Recovered stale pending posts");

  return count;
}

async function recoverStalePendingReposts(): Promise<number> {
  const cutoff = new Date(Date.now() - STALE_PENDING_MINUTES * 60 * 1000);
  const errorMessage = "Reposting was interrupted before completion. Use the repost action to try again.";

  const stalePosts = await prisma.post.findMany({
    where: {
      repostStatus: "pending",
      updatedAt: { lt: cutoff },
    },
    select: { id: true },
  });

  if (stalePosts.length === 0) {
    return 0;
  }

  const { count } = await prisma.post.updateMany({
    where: { id: { in: stalePosts.map((post) => post.id) }, repostStatus: "pending", updatedAt: { lt: cutoff } },
    data: {
      repostStatus: "failed",
      repostErrorMessage: errorMessage,
    },
  });

  log.warn({ count, staleMinutes: STALE_PENDING_MINUTES }, "Recovered stale pending reposts");
  return count;
}

async function recoverStalePendingFirstComments(): Promise<number> {
  const cutoff = new Date(Date.now() - STALE_PENDING_MINUTES * 60 * 1000);
  const errorMessage = "Posting the first comment was interrupted before completion.";

  const stalePosts = await prisma.post.findMany({
    where: {
      firstCommentStatus: "pending",
      updatedAt: { lt: cutoff },
    },
    select: { id: true },
  });

  if (stalePosts.length === 0) {
    return 0;
  }

  const { count } = await prisma.post.updateMany({
    where: { id: { in: stalePosts.map((post) => post.id) }, firstCommentStatus: "pending", updatedAt: { lt: cutoff } },
    data: {
      firstCommentStatus: "failed",
      firstCommentErrorMessage: errorMessage,
    },
  });

  log.warn({ count, staleMinutes: STALE_PENDING_MINUTES }, "Recovered stale pending first comments");
  return count;
}

/**
 * Atomically claims posts for this dispatch run by flipping them from
 * "scheduled" to "pending". A post whose status already changed (claimed by a
 * concurrent run, or edited by the user) is filtered out, which makes
 * overlapping dispatch runs safe: each due post is published at most once.
 */
async function claimPosts(posts: DuePost[]): Promise<DuePost[]> {
  const claimed: DuePost[] = [];
  const claimedIds = new Set<string>();

  for (const post of posts) {
    if (post.quotePostId && post.quotePost?.status === "scheduled" && !claimedIds.has(post.quotePostId)) {
      log.info(
        { postId: post.id, quotePostId: post.quotePostId },
        "Quote source was not claimed in this run — deferring quote",
      );
      continue;
    }

    const { count } = await prisma.post.updateMany({
      where: { id: post.id, status: "scheduled", updatedAt: post.updatedAt, scheduledFor: post.scheduledFor },
      data: { status: "pending" },
    });

    if (count === 1) {
      claimed.push(post);
      claimedIds.add(post.id);
    } else {
      log.info({ postId: post.id }, "Post no longer claimable — skipping (claimed elsewhere or edited)");
    }
  }

  return claimed;
}

/**
 * Publishes claimed posts in dependency waves. Independent posts in a wave
 * still run concurrently, while a quote waits for a source claimed in the
 * same dispatch run to finish and persist its platform IDs first.
 */
async function publishClaimedPosts(posts: DuePost[]): Promise<DispatchPostResult[]> {
  const claimedIds = new Set(posts.map((post) => post.id));
  const completedIds = new Set<string>();
  const remaining = [...posts];
  const results: DispatchPostResult[] = [];

  while (remaining.length > 0) {
    let ready = remaining.filter(
      (post) => !post.quotePostId || !claimedIds.has(post.quotePostId) || completedIds.has(post.quotePostId),
    );

    if (ready.length === 0) {
      log.error(
        { postIds: remaining.map((post) => post.id) },
        "Cyclic quote dependencies detected; publishing will fail them with a source-state error",
      );
      ready = [...remaining];
    }

    const waveResults = await Promise.all(ready.map((post) => publishScheduledPost(post)));
    results.push(...waveResults);

    const readyIds = new Set(ready.map((post) => post.id));
    for (const post of ready) completedIds.add(post.id);
    for (let index = remaining.length - 1; index >= 0; index -= 1) {
      if (readyIds.has(remaining[index].id)) remaining.splice(index, 1);
    }
  }

  return results;
}

async function claimReposts(posts: DueRepostPost[]): Promise<DueRepostPost[]> {
  const claimed: DueRepostPost[] = [];

  for (const post of posts) {
    const { count } = await prisma.post.updateMany({
      where: {
        id: post.id,
        status: "published",
        repostStatus: "scheduled",
        updatedAt: post.updatedAt,
        repostDueAt: post.repostDueAt,
      },
      data: { repostStatus: "pending" },
    });

    if (count === 1) {
      claimed.push(post);
    } else {
      log.info({ postId: post.id }, "Repost no longer claimable — skipping");
    }
  }

  return claimed;
}

async function claimFirstComments(posts: DueFirstCommentPost[]): Promise<DueFirstCommentPost[]> {
  const claimed: DueFirstCommentPost[] = [];

  for (const post of posts) {
    const { count } = await prisma.post.updateMany({
      where: {
        id: post.id,
        status: "published",
        firstCommentStatus: "scheduled",
        updatedAt: post.updatedAt,
        firstCommentDueAt: post.firstCommentDueAt,
      },
      data: { firstCommentStatus: "pending" },
    });

    if (count === 1) {
      claimed.push(post);
    } else {
      log.info({ postId: post.id }, "First comment no longer claimable — skipping");
    }
  }

  return claimed;
}

/**
 * Disconnecting an account removes its link from scheduled posts. Team releases
 * persist every selected destination as an accountOverrides key (one key for
 * legacy split deliveries, all keys for aggregated ones), so compare against
 * those IDs. A destination that already published no longer needs its link.
 */
function missingTeamDestinations(post: DuePost, succeededAccountIds: Set<string>): string[] {
  const overrides = post.accountOverrides;
  if (!post.workspaceReview || !overrides || typeof overrides !== "object" || Array.isArray(overrides)) return [];
  const linkedIds = new Set(post.accounts.map((account) => account.id));
  return Object.keys(overrides).filter((id) => !linkedIds.has(id) && !succeededAccountIds.has(id));
}

/** Failures for disconnected destinations, so the accounts that remain can still publish. */
function missingDestinationFailures(post: DuePost, accountIds: string[]): PostingResult[] {
  const previous = (post.errorDetails as { failedPlatforms?: Array<{ accountId?: string; platform?: string }> } | null)
    ?.failedPlatforms;
  const variants = (post.workspaceReview?.snapshot as Partial<Snapshot> | null | undefined)?.variants ?? [];
  return accountIds.map((accountId) => ({
    accountId,
    platform:
      variants.find((variant) => variant.accountId === accountId)?.platform ??
      (Array.isArray(previous) ? previous.find((failure) => failure.accountId === accountId)?.platform : undefined) ??
      "",
    success: false,
    error: "ACCOUNT_NOT_FOUND",
    message: ACCOUNTS_NO_LONGER_EXIST,
  }));
}

/**
 * Accounts this dispatch may publish to. A staggered post only publishes the
 * accounts whose own time has arrived (plus deferred accounts whose own retry
 * time has arrived); every other post keeps the pre-existing selection.
 */
function getDispatchAccounts(post: DuePost, now: Date): DuePost["accounts"] {
  const deferredAccountIds = getDeferredAccountIds(post.errorDetails);
  if (!isStaggered(post))
    return post.accounts.filter((account) => !deferredAccountIds || deferredAccountIds.has(account.id));
  const due = new Set(
    dueStaggeredAccountIds(
      {
        scheduledFor: post.scheduledFor,
        accountIds: post.accounts.map((account) => account.id),
        accountSchedules: post.accountSchedules,
        accountResults: post.accountResults as AccountResultsMap | null,
      },
      now,
    ),
  );
  // A deferred account is retried at its own time, not when a later account's batch happens to run.
  const retryTimes = getDeferredAccountTimes(post.errorDetails);
  const retryDue = (accountId: string) => (retryTimes.get(accountId) ?? 0) <= now.getTime();
  return post.accounts.filter(
    (account) => due.has(account.id) || (deferredAccountIds?.has(account.id) && retryDue(account.id)),
  );
}

/**
 * Deferred accounts of a staggered post whose own retry time has not arrived,
 * so this batch leaves them alone. Accounts the batch handled are excluded.
 */
function carriedRetries(post: DuePost, attemptedIds: ReadonlySet<string>): Map<string, number> {
  if (!isStaggered(post)) return new Map();
  const deferred = getDeferredAccountIds(post.errorDetails);
  const results = post.accountResults as AccountResultsMap | null;
  const times = getDeferredAccountTimes(post.errorDetails);
  const carried = new Map<string, number>();
  for (const account of post.accounts) {
    const at = times.get(account.id);
    if (!deferred?.has(account.id) || at === undefined || attemptedIds.has(account.id)) continue;
    if (results?.[account.id]?.success) continue;
    carried.set(account.id, at);
  }
  return carried;
}

/**
 * When a staggered post must run next: the earliest time among accounts not
 * attempted yet and deferred accounts still waiting for their own retry time.
 * `attemptedIds` (accounts this batch handled, e.g. paused TikTok accounts)
 * never count, so their own past row cannot pull the pointer into the past.
 * Null when nothing is left (or the post is not staggered).
 */
function nextStaggeredTime(
  post: DuePost,
  accountResults: AccountResultsMap | null | undefined,
  attemptedIds: ReadonlySet<string> = new Set(),
): Date | null {
  if (!isStaggered(post)) return null;
  const rows = effectiveScheduleRows(
    post.accounts.map((account) => account.id),
    post.accountSchedules,
    post.scheduledFor,
  ).filter((row) => !attemptedIds.has(row.accountId));
  const next = nextStaggeredScheduledFor(rows, accountResults);
  const retryTimes = [...carriedRetries(post, attemptedIds).values()];
  const times = [...(next ? [next.getTime()] : []), ...retryTimes];
  return times.length > 0 ? new Date(Math.min(...times)) : null;
}

function earlierOf(...dates: Array<Date | null>): Date {
  return new Date(Math.min(...dates.filter((date): date is Date => date !== null).map((date) => date.getTime())));
}

/** Failed entries of a staggered post's accountResults that the current batch did not just attempt. */
function priorStaggeredFailures(accountResults: AccountResultsMap, attempted: PostingResult[]): PostingResult[] {
  const attemptedIds = new Set(attempted.map((result) => result.accountId));
  return Object.values(accountResults)
    .filter((entry) => !entry.success && !attemptedIds.has(entry.accountId))
    .map((entry) => ({
      accountId: entry.accountId,
      platform: entry.platform,
      success: false,
      error: entry.error,
      message: entry.message,
    }));
}

function getRateLimit(platform: string): PlatformRateLimit {
  return PLATFORM_RATE_LIMITS[platform.toLowerCase()] ?? DEFAULT_RATE_LIMIT;
}

async function getSentCountForPlatform(platform: string, intervalMinutes: number): Promise<number> {
  const windowStart = new Date(Date.now() - intervalMinutes * 60 * 1000);

  return prisma.publishAttempt.count({
    where: { platform: mapPlatformName(platform), createdAt: { gt: windowStart } },
  });
}

/**
 * Staggered post with accounts still waiting for their own time: record this
 * batch and move the dispatcher pointer to the next account. Like a deferred
 * retry it is neither published nor failed, so no webhook and no repost.
 */
async function continueStaggeredPost(
  post: DuePost,
  nextAt: Date,
  accountResults: Prisma.InputJsonValue,
  threadResultsByAccount: Record<string, unknown> | undefined,
  anyFailure: boolean,
  carried: Map<string, number> = new Map(),
): Promise<DispatchPostResult> {
  // Deferred accounts still waiting for their own retry time keep their bookkeeping.
  const previousFailures = (post.errorDetails as { failedPlatforms?: Array<{ accountId?: string }> } | null)
    ?.failedPlatforms;
  await prisma.post.update({
    where: { id: post.id },
    data: {
      status: "scheduled",
      scheduledFor: nextAt,
      tiktokRetryApproved: false,
      errorMessage: null,
      errorDetails:
        carried.size > 0
          ? (sanitizeForJson({
              ...retryAccountFields([...carried.keys()], carried),
              failedPlatforms: Array.isArray(previousFailures)
                ? previousFailures.filter((failure) => failure.accountId && carried.has(failure.accountId))
                : [],
            }) as Prisma.InputJsonValue)
          : Prisma.DbNull,
      accountResults,
      threadResults: threadResultsByAccount
        ? (sanitizeForJson(threadResultsByAccount) as Prisma.InputJsonValue)
        : Prisma.DbNull,
    },
  });
  return { postId: post.id, success: !anyFailure, status: "scheduled" };
}

async function failPostWithResults(
  post: DuePost,
  failedResults: PostingResult[],
  accountResults: AccountResultsMap,
  threadResultsByAccount: Record<string, unknown> | undefined,
): Promise<DispatchPostResult> {
  const errorMessage =
    failedResults.length === 1
      ? failedResults[0].message || failedResults[0].error || "Unknown error"
      : `Failed on ${failedResults.length} platform(s)`;

  const errorDetails = sanitizeForJson({
    ...(post.errorDetails as Record<string, unknown> | null),
    retryAccountIds: undefined,
    retryAccountTimes: undefined,
    failedPlatforms: failedResults.map((result) => ({
      accountId: result.accountId,
      platform: result.platform,
      error: result.error,
      message: result.message,
      details: result.details,
      threadResults: result.threadResults,
    })),
  }) as Prisma.InputJsonValue;

  await prisma.post.update({
    where: { id: post.id },
    data: {
      status: "failed",
      errorMessage,
      errorDetails,
      accountResults: sanitizeForJson(accountResults) as Prisma.InputJsonValue,
      threadResults: threadResultsByAccount
        ? (sanitizeForJson(threadResultsByAccount) as Prisma.InputJsonValue)
        : Prisma.DbNull,
      repostDueAt: null,
      repostStatus: "not_applicable",
      firstCommentDueAt: null,
      firstCommentStatus: "not_applicable",
    },
  });

  await dispatchPostWebhooks(post.userId, "post.failed", {
    id: post.id,
    status: "failed",
    message: post.message,
    errorMessage,
    accountResults,
  });

  return {
    postId: post.id,
    success: false,
    status: "failed",
    errorMessage,
  };
}

async function publishScheduledPost(post: DuePost): Promise<DispatchPostResult> {
  const previousResults = (post.accountResults as AccountResultsMap | null) ?? undefined;
  const succeededAccountIds = getSucceededAccountIds(previousResults);
  const deferredAccountIds = getDeferredAccountIds(post.errorDetails);
  const missingIds = new Set([
    ...missingTeamDestinations(post, succeededAccountIds),
    ...[...(deferredAccountIds ?? [])].filter((id) => !post.accounts.some((account) => account.id === id)),
  ]);
  const missingAccount = missingIds.size > 0;

  // A retried post (rescheduled after a partial failure) only publishes to
  // the accounts that have no recorded success — never double-post.
  // A staggered post additionally restricts this to the accounts whose own
  // publish time has arrived.
  const staggered = isStaggered(post);
  const pendingAccountIds = getDispatchAccounts(post, new Date())
    .map((account) => account.id)
    .filter((id) => !succeededAccountIds.has(id));
  const pausedResults = await pausedTikTokResults(
    post.accounts.filter((a) => a.platform === "tiktok" && pendingAccountIds.includes(a.id)).map((a) => a.id),
    post.tiktokRetryApproved,
  );
  const pausedIds = new Set(pausedResults.map((result) => result.accountId));
  const accountIds = pendingAccountIds.filter((id) => !pausedIds.has(id));

  if (accountIds.length === 0 && pausedResults.length > 0 && !missingAccount) {
    const minuteOnly = pausedResults.every((result) => result.error === "LOCAL_RATE_LIMIT");
    // A staggered post with other accounts still waiting must not be paused as
    // a whole: the paused account stays un-attempted and the pointer moves to
    // the next account that can publish. Its own past row never counts.
    const nextOther = nextStaggeredTime(post, previousResults, pausedIds);
    const othersWaiting = nextOther !== null;
    await prisma.post.update({
      where: { id: post.id },
      data: {
        status: "scheduled",
        tiktokPaused: !minuteOnly && !othersWaiting,
        ...(minuteOnly
          ? { scheduledFor: earlierOf(new Date(Date.now() + 60_000), nextOther) }
          : othersWaiting
            ? { scheduledFor: nextOther }
            : {}),
        errorMessage: pausedResults[0].message,
        errorDetails: sanitizeForJson({
          ...(post.errorDetails as Record<string, unknown> | null),
          failedPlatforms: deferredAccountIds ? mergeDeferredFailures(post.errorDetails, pausedResults) : pausedResults,
        }) as Prisma.InputJsonValue,
      },
    });
    return {
      postId: post.id,
      success: false,
      status: minuteOnly || othersWaiting ? "scheduled" : "blocked",
      errorMessage: pausedResults[0].message,
    };
  }

  if (succeededAccountIds.size > 0) {
    log.info(
      { postId: post.id, skippedAccounts: [...succeededAccountIds], remainingAccounts: accountIds },
      "Skipping accounts that already published successfully",
    );
  }

  if (accountIds.length === 0 && !missingAccount && staggered) {
    // Nothing is due (e.g. the pointer was moved earlier than any account).
    const nextAt = nextStaggeredTime(post, previousResults);
    if (nextAt) {
      await prisma.post.update({ where: { id: post.id }, data: { status: "scheduled", scheduledFor: nextAt } });
      return { postId: post.id, success: true, status: "scheduled" };
    }
    const earlierFailures = priorStaggeredFailures(previousResults ?? {}, []);
    if (earlierFailures.length > 0) {
      return failPostWithResults(
        post,
        earlierFailures,
        previousResults ?? {},
        (post.threadResults as Record<string, unknown> | null) ?? undefined,
      );
    }
  }

  if (accountIds.length === 0 && !missingAccount) {
    const publishedAt = new Date();
    const repostState = buildPublishedRepostState({
      enabled: post.repostEnabled,
      delayHours: post.repostDelayHours,
      accountResults: previousResults,
      publishedAt,
    });
    const firstCommentState = buildPublishedFirstCommentState({
      enabled: post.firstCommentEnabled === true,
      text: post.firstCommentText,
      delayMinutes: post.firstCommentDelayMinutes ?? 0,
      accountResults: previousResults,
      accounts: post.accounts,
      accountOptions: (post.accountOptions as AccountOptionsMap | null) ?? undefined,
      publishedAt,
    });
    await prisma.post.update({
      where: { id: post.id },
      data: {
        status: "published",
        publishedAt,
        errorMessage: null,
        errorDetails: Prisma.DbNull,
        repostDueAt: repostState.repostDueAt,
        repostStatus: repostState.repostStatus,
        repostResults: Prisma.DbNull,
        repostErrorMessage: null,
        repostErrorDetails: Prisma.DbNull,
        firstCommentDueAt: firstCommentState.firstCommentDueAt,
        firstCommentStatus: firstCommentState.firstCommentStatus,
        firstCommentResults: Prisma.DbNull,
        firstCommentErrorMessage: null,
        firstCommentErrorDetails: Prisma.DbNull,
      },
    });
    if (firstCommentState.shouldDispatchImmediately && post.firstCommentText) {
      await executeImmediateFirstComment({
        postId: post.id,
        userId: post.userId,
        text: post.firstCommentText,
        accounts: post.accounts,
        accountResults: previousResults,
        accountOptions: (post.accountOptions as AccountOptionsMap | null) ?? undefined,
        observability: {
          source: "scheduler",
          ...(post.user?.email ? { userEmail: post.user.email } : {}),
          ...(post.user?.name ? { userName: post.user.name } : {}),
        },
      });
    }
    await dispatchPostWebhooks(post.userId, "post.published", {
      id: post.id,
      status: "published",
      message: post.message,
      publishedAt: publishedAt.toISOString(),
      accountResults: previousResults,
    });

    return { postId: post.id, success: true, status: "published" };
  }

  let preflightValidationFailed = false;
  try {
    // Connected accounts still publish when another one was disconnected. The
    // missing one is recorded as failed, so the post never looks complete.
    if (missingAccount && accountIds.length === 0) throw new Error(ACCOUNTS_NO_LONGER_EXIST);
    if (post.tiktokRetryApproved)
      await prisma.post.update({ where: { id: post.id }, data: { tiktokRetryApproved: false } });
    await assertActiveSubscription(post.userId, {
      action: "publish_scheduled_post",
      postId: post.id,
      socialAccounts: toBillingSocialAccounts(post.accounts),
    });

    // Revalidate at dispatch time as well as creation time. Remote URLs can
    // change while a post is waiting in the queue, and this also protects
    // posts scheduled before trusted size measurement was introduced.
    const tagged = tagPostContent(
      {
        message: post.message,
        accountOverrides: (post.accountOverrides as AccountOverridesMap | null) ?? undefined,
        thread: post.thread ?? undefined,
      },
      normalizeLinkUtm(post.linkUtm),
    );
    const validation = await validatePostForAccounts({
      userId: post.userId,
      workspaceId: post.workspaceReview?.post.workspaceId,
      message: tagged.message,
      media: post.media,
      accountIds,
      accountOptions: (post.accountOptions as AccountOptionsMap | null) ?? undefined,
      accountOverrides: tagged.accountOverrides,
      thread: tagged.thread,
      firstComment: post.firstCommentEnabled
        ? {
            enabled: true,
            text: post.firstCommentText ?? "",
            delayMinutes: post.firstCommentDelayMinutes ?? 0,
          }
        : undefined,
    });
    if (validation.accounts.length !== accountIds.length) {
      throw new Error(ACCOUNTS_NO_LONGER_EXIST);
    }
    if (!validation.summary.isValid) {
      preflightValidationFailed = true;
      throw new ValidationError(
        validation,
        serverMessage("Scheduled post failed validation: {{value1}}", {
          value1: String(validation.summary.errors.map((issue) => issue.message).join("; ")),
        }),
      );
    }

    let quoteTargets;
    if (post.quotePostId) {
      const quoteSource = await prisma.post.findFirst({
        where: { id: post.quotePostId, userId: post.userId },
        select: {
          status: true,
          accountResults: true,
          accounts: { select: { id: true, platform: true } },
        },
      });

      if (!quoteSource) {
        throw new Error("The post selected for quoting no longer exists.");
      }
      if (["draft", "scheduled", "pending"].includes(quoteSource.status)) {
        throw new Error("The post selected for quoting has not been published yet.");
      }
      if (quoteSource.status === "failed" && !hasSuccessfulQuoteSourceResult(quoteSource)) {
        throw new Error("The post selected for quoting failed before it produced any platform posts.");
      }

      const destinationAccounts = post.accounts.filter((account) => accountIds.includes(account.id));
      quoteTargets = buildQuoteTargets(quoteSource, destinationAccounts);
    }

    const postingResults = await postToAccounts(
      post.userId,
      tagged.message,
      post.media,
      accountIds,
      (post.accountOptions as AccountOptionsMap | null) ?? undefined,
      tagged.accountOverrides,
      tagged.thread,
      quoteTargets,
      undefined,
      {
        postId: post.id,
        source: "scheduler",
        ...(post.scheduledFor ? { scheduledFor: post.scheduledFor.toISOString() } : {}),
        ...(post.user?.email ? { userEmail: post.user.email } : {}),
        ...(post.user?.name ? { userName: post.user.name } : {}),
      },
      post.tiktokRetryApproved,
      previousResults,
    );

    // postToAccounts skips accounts that vanished after preflight. For a team
    // delivery, record them as unsent so the delivery cannot look complete.
    if (post.workspaceReview) {
      const returnedIds = new Set(postingResults.map((result) => result.accountId));
      for (const account of post.accounts) {
        if (!accountIds.includes(account.id) || returnedIds.has(account.id)) continue;
        postingResults.push({
          accountId: account.id,
          platform: account.platform,
          success: false,
          error: "ACCOUNT_NOT_FOUND",
          message: ACCOUNTS_NO_LONGER_EXIST,
        });
      }
    }

    postingResults.push(...pausedResults);
    const summary = getPostingSummary(postingResults);
    const failedResults = deferredAccountIds
      ? mergeDeferredFailures(post.errorDetails, postingResults)
      : postingResults.filter((result) => !result.success);
    const missingFailures = missingDestinationFailures(post, [...missingIds]);
    const accountResults = mergeAccountResults(previousResults, [...postingResults, ...missingFailures]);
    const sanitizedAccountResults = sanitizeForJson(accountResults) as Prisma.InputJsonValue;

    // Build accountId → ThreadSegmentResult[] map for accounts that posted as a thread.
    const threadResultsByAccount = postingResults.reduce<Record<string, unknown>>(
      (acc, result) => {
        if (result.threadResults) acc[result.accountId] = result.threadResults;
        return acc;
      },
      { ...(post.threadResults as Record<string, unknown> | null) },
    );
    const hasThreadResults = Object.keys(threadResultsByAccount).length > 0;

    // Staggered posts: accounts whose own time has not arrived yet are still
    // waiting, and failures from earlier batches stay on the final outcome.
    // Deferred accounts whose own retry time has not arrived are left for later.
    const attemptedIds = new Set(postingResults.map((result) => result.accountId));
    const carried = carriedRetries(post, attemptedIds);
    const nextAt = nextStaggeredTime(post, accountResults, attemptedIds);
    const priorFailures = staggered ? priorStaggeredFailures(accountResults, postingResults) : [];
    const keepWaiting = (anyFailure: boolean) =>
      continueStaggeredPost(
        post,
        nextAt as Date,
        sanitizedAccountResults,
        hasThreadResults ? threadResultsByAccount : undefined,
        anyFailure,
        carried,
      );

    const onlyCarriedFailures = failedResults.every((failure) => carried.has(failure.accountId));
    if (summary.overallSuccess && onlyCarriedFailures && nextAt) return keepWaiting(false);

    if (
      summary.overallSuccess &&
      failedResults.length === 0 &&
      priorFailures.length === 0 &&
      missingFailures.length === 0
    ) {
      const publishedAt = new Date();
      const repostState = buildPublishedRepostState({
        enabled: post.repostEnabled,
        delayHours: post.repostDelayHours,
        accountResults,
        publishedAt,
      });
      const firstCommentState = buildPublishedFirstCommentState({
        enabled: post.firstCommentEnabled === true,
        text: post.firstCommentText,
        delayMinutes: post.firstCommentDelayMinutes ?? 0,
        accountResults,
        accounts: post.accounts,
        accountOptions: (post.accountOptions as AccountOptionsMap | null) ?? undefined,
        publishedAt,
      });
      await prisma.post.update({
        where: { id: post.id },
        data: {
          status: "published",
          publishedAt,
          errorMessage: null,
          errorDetails: Prisma.DbNull,
          accountResults: sanitizedAccountResults,
          threadResults: hasThreadResults
            ? (sanitizeForJson(threadResultsByAccount) as Prisma.InputJsonValue)
            : Prisma.DbNull,
          repostDueAt: repostState.repostDueAt,
          repostStatus: repostState.repostStatus,
          repostResults: Prisma.DbNull,
          repostErrorMessage: null,
          repostErrorDetails: Prisma.DbNull,
          firstCommentDueAt: firstCommentState.firstCommentDueAt,
          firstCommentStatus: firstCommentState.firstCommentStatus,
          firstCommentResults: Prisma.DbNull,
          firstCommentErrorMessage: null,
          firstCommentErrorDetails: Prisma.DbNull,
        },
      });

      if (firstCommentState.shouldDispatchImmediately && post.firstCommentText) {
        await executeImmediateFirstComment({
          postId: post.id,
          userId: post.userId,
          text: post.firstCommentText,
          accounts: post.accounts,
          accountResults,
          accountOptions: (post.accountOptions as AccountOptionsMap | null) ?? undefined,
          observability: {
            source: "scheduler",
            ...(post.user?.email ? { userEmail: post.user.email } : {}),
            ...(post.user?.name ? { userName: post.user.name } : {}),
          },
        });
      }

      await dispatchPostWebhooks(post.userId, "post.published", {
        id: post.id,
        status: "published",
        message: post.message,
        publishedAt: publishedAt.toISOString(),
        accountResults,
      });

      return {
        postId: post.id,
        success: true,
        status: "published",
      };
    }

    const currentFailures = postingResults.filter((result) => !result.success);
    if (
      currentFailures.length > 0 &&
      currentFailures.every((result) => ["LOCAL_RATE_LIMIT", "TIKTOK_ACCOUNT_PAUSED"].includes(result.error ?? "")) &&
      currentFailures.some((result) => result.error === "TIKTOK_ACCOUNT_PAUSED")
    ) {
      // A staggered post with other accounts still waiting is not paused as a
      // whole: later accounts keep their own times and only the paused TikTok
      // account waits. With nothing else left it falls back to a post-level pause.
      const othersWaiting = staggered && nextAt !== null;
      await prisma.post.update({
        where: { id: post.id },
        data: {
          status: "scheduled",
          tiktokPaused: !othersWaiting,
          ...(othersWaiting ? { scheduledFor: nextAt } : {}),
          // A staggered post leaves paused accounts unattempted so they publish once uploads resume.
          accountResults: staggered
            ? (sanitizeForJson(
                Object.fromEntries(
                  Object.entries(accountResults).filter(
                    ([accountId, entry]) =>
                      entry.success || !currentFailures.some((failure) => failure.accountId === accountId),
                  ),
                ),
              ) as Prisma.InputJsonValue)
            : sanitizedAccountResults,
          threadResults: sanitizeForJson(threadResultsByAccount) as Prisma.InputJsonValue,
          errorMessage: "TikTok uploads are paused. Schedule another attempt later.",
          errorDetails: sanitizeForJson({
            ...(post.errorDetails as Record<string, unknown> | null),
            ...(staggered &&
              (carried.size > 0
                ? retryAccountFields([...carried.keys()], carried)
                : { retryAccountIds: undefined, retryAccountTimes: undefined })),
            failedPlatforms: failedResults,
          }) as Prisma.InputJsonValue,
        },
      });
      return { postId: post.id, success: false, status: othersWaiting ? "scheduled" : "blocked" };
    }
    if (
      await deferPostRetry(
        post.id,
        postingResults,
        accountResults,
        threadResultsByAccount,
        post.tiktokRetryApproved ?? false,
        post.errorDetails,
        {
          report: { userId: post.userId, userEmail: post.user?.email, source: "scheduler", accounts: post.accounts },
          ...(staggered && { trackRetryAccounts: true, notLaterThan: nextAt, carriedRetries: carried }),
        },
      )
    )
      return { postId: post.id, success: false, status: "scheduled" };
    if (currentFailures.length > 0 && currentFailures.every((result) => result.error === "LOCAL_RATE_LIMIT")) {
      await prisma.post.update({
        where: { id: post.id },
        data: {
          status: "scheduled",
          scheduledFor: earlierOf(new Date(Date.now() + 60_000), nextAt),
          tiktokRetryApproved: post.tiktokRetryApproved ?? false,
          errorMessage: "Queued — waiting for publishing capacity. Another attempt is scheduled in one minute.",
          errorDetails: sanitizeForJson({
            ...(post.errorDetails as Record<string, unknown> | null),
            failedPlatforms: failedResults,
            // Retry only these accounts; the staggered ones keep their own times.
            ...(staggered &&
              retryAccountFields(
                [...currentFailures.map((result) => result.accountId), ...carried.keys()],
                new Map([
                  ...carried,
                  ...currentFailures.map((result): [string, number] => [result.accountId, Date.now() + 60_000]),
                ]),
              )),
          }) as Prisma.InputJsonValue,
          accountResults: sanitizedAccountResults,
          threadResults: sanitizeForJson(threadResultsByAccount) as Prisma.InputJsonValue,
        },
      });
      return { postId: post.id, success: false, status: "scheduled" };
    }

    if (nextAt) return keepWaiting(currentFailures.length > 0);

    const currentAndMissing = [
      ...failedResults.filter((result) => !missingIds.has(result.accountId)),
      ...missingFailures,
    ];
    const finalFailures = [
      ...currentAndMissing,
      ...priorFailures.filter((prior) => !currentAndMissing.some((result) => result.accountId === prior.accountId)),
    ];
    return failPostWithResults(
      post,
      finalFailures,
      accountResults,
      hasThreadResults ? threadResultsByAccount : undefined,
    );
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : "Unknown error while publishing scheduled post";
    const failureContext = {
      postId: post.id,
      userId: post.userId,
      userEmail: post.user?.email,
      userName: post.user?.name,
      accountIds: post.accounts.map((account) => account.id),
      platforms: [...new Set(post.accounts.map((account) => account.platform))],
      scheduledFor: post.scheduledFor.toISOString(),
    };

    if (error instanceof PaymentRequiredError) {
      log.info({ ...apiErrorLogPayload(error), ...failureContext }, "Scheduled post blocked by billing gate");

      await prisma.post.update({
        where: { id: post.id },
        data: {
          // Keep the post in the existing recoverable Failed view, but classify
          // the dispatch outcome separately: an expected billing stop is not a
          // publishing or scheduler error.
          status: "failed",
          errorMessage,
          errorDetails: sanitizeForJson({
            code: "BILLING_ACCESS_REQUIRED",
            reason: "billing_access_required",
          }) as Prisma.InputJsonValue,
          repostDueAt: null,
          repostStatus: "not_applicable",
          firstCommentDueAt: null,
          firstCommentStatus: "not_applicable",
        },
      });

      await dispatchPostWebhooks(post.userId, "post.failed", {
        id: post.id,
        status: "failed",
        message: post.message,
        errorMessage,
      });

      return {
        postId: post.id,
        success: false,
        status: "blocked",
        errorMessage,
      };
    }

    if (error instanceof ValidationError) {
      log.error({ ...apiErrorLogPayload(error), ...failureContext }, "Scheduled post failed validation");
    } else {
      log.error({ err: serializeError(error), ...failureContext }, "Scheduled post failed before completion");
    }

    await prisma.post.update({
      where: { id: post.id },
      data: {
        status: "failed",
        errorMessage,
        errorDetails: sanitizeForJson({
          ...(preflightValidationFailed && { code: SCHEDULED_PREFLIGHT_VALIDATION_FAILED }),
          error: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        }) as Prisma.InputJsonValue,
        repostDueAt: null,
        repostStatus: "not_applicable",
        firstCommentDueAt: null,
        firstCommentStatus: "not_applicable",
      },
    });

    await dispatchPostWebhooks(post.userId, "post.failed", {
      id: post.id,
      status: "failed",
      message: post.message,
      errorMessage,
    });

    return {
      postId: post.id,
      success: false,
      status: "failed",
      errorMessage,
    };
  }
}

async function dispatchAutoRepost(post: DueRepostPost): Promise<DispatchPostResult> {
  const targets = buildRepostTargets(post);

  if (targets.length === 0) {
    await prisma.post.update({
      where: { id: post.id },
      data: {
        repostStatus: "not_applicable",
        repostDueAt: null,
        repostErrorMessage: null,
        repostErrorDetails: Prisma.DbNull,
      },
    });
    return { postId: post.id, success: true, status: "published" };
  }

  try {
    await assertActiveSubscription(post.userId, {
      action: "publish_scheduled_repost",
      postId: post.id,
      socialAccounts: toBillingSocialAccounts(post.accounts),
    });

    const results = await repostToAccounts(
      post.userId,
      targets,
      (post.accountOptions as AccountOptionsMap | null) ?? undefined,
      {
        content: post.message,
        postId: post.id,
        source: "scheduler",
        ...(post.user?.email ? { userEmail: post.user.email } : {}),
        ...(post.user?.name ? { userName: post.user.name } : {}),
      },
    );
    const outcome = summarizeRepostOutcome(results);
    const repostResults = outcome.repostResults as unknown as Prisma.InputJsonValue;

    if (
      results.some((result) => !result.success) &&
      results.filter((result) => !result.success).every((result) => result.error === "LOCAL_RATE_LIMIT")
    ) {
      await prisma.post.update({
        where: { id: post.id },
        data: { repostStatus: "scheduled", repostDueAt: new Date(Date.now() + 60_000), repostResults },
      });
      return { postId: post.id, success: false, status: "scheduled" };
    }

    if (outcome.summary.overallSuccess) {
      await prisma.post.update({
        where: { id: post.id },
        data: {
          repostStatus: "completed",
          repostedAt: new Date(),
          repostResults,
          repostErrorMessage: null,
          repostErrorDetails: Prisma.DbNull,
        },
      });

      return { postId: post.id, success: true, status: "published" };
    }

    await prisma.post.update({
      where: { id: post.id },
      data: {
        repostStatus: "failed",
        repostResults,
        repostErrorMessage: outcome.errorMessage,
        repostErrorDetails: (outcome.errorDetails ?? Prisma.DbNull) as Prisma.InputJsonValue,
      },
    });

    return { postId: post.id, success: false, status: "failed", errorMessage: outcome.errorMessage ?? undefined };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : "Unknown error while reposting";

    if (error instanceof PaymentRequiredError) {
      log.info({ ...apiErrorLogPayload(error), postId: post.id }, "Scheduled repost blocked by billing gate");

      await prisma.post.update({
        where: { id: post.id },
        data: {
          repostStatus: "failed",
          repostErrorMessage: errorMessage,
          repostErrorDetails: sanitizeForJson({
            code: "BILLING_ACCESS_REQUIRED",
            reason: "billing_access_required",
          }) as Prisma.InputJsonValue,
        },
      });

      return { postId: post.id, success: false, status: "blocked", errorMessage };
    }

    log.error({ err: serializeError(error), postId: post.id }, "Scheduled repost failed before completion");

    await prisma.post.update({
      where: { id: post.id },
      data: {
        repostStatus: "failed",
        repostErrorMessage: errorMessage,
        repostErrorDetails: sanitizeForJson({
          error: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        }) as Prisma.InputJsonValue,
      },
    });

    return { postId: post.id, success: false, status: "failed", errorMessage };
  }
}

async function dispatchScheduledFirstComment(post: DueFirstCommentPost): Promise<DispatchPostResult> {
  if (!(await hasFeature(post.userId, Feature.BIGBANG))) {
    await prisma.post.update({
      where: { id: post.id },
      data: {
        firstCommentStatus: "not_applicable",
        firstCommentDueAt: null,
        firstCommentErrorMessage: null,
        firstCommentErrorDetails: Prisma.DbNull,
      },
    });
    return { postId: post.id, success: true, status: "published" };
  }

  const text = post.firstCommentText?.trim() ?? "";
  const targets = buildFirstCommentTargets(post);

  if (!text || targets.length === 0) {
    await prisma.post.update({
      where: { id: post.id },
      data: {
        firstCommentStatus: "not_applicable",
        firstCommentDueAt: null,
        firstCommentErrorMessage: null,
        firstCommentErrorDetails: Prisma.DbNull,
      },
    });
    return { postId: post.id, success: true, status: "published" };
  }

  try {
    await assertActiveSubscription(post.userId, {
      action: "publish_scheduled_first_comment",
      postId: post.id,
      socialAccounts: toBillingSocialAccounts(post.accounts),
    });

    const results = await commentOnAccounts(
      post.userId,
      text,
      targets,
      (post.accountOptions as AccountOptionsMap | null) ?? undefined,
      {
        content: text,
        postId: post.id,
        source: "scheduler",
        ...(post.user?.email ? { userEmail: post.user.email } : {}),
        ...(post.user?.name ? { userName: post.user.name } : {}),
      },
    );
    const outcome = summarizeFirstCommentOutcome(results);
    const firstCommentResults = outcome.firstCommentResults as unknown as Prisma.InputJsonValue;

    if (
      results.some((result) => !result.success) &&
      results.filter((result) => !result.success).every((result) => result.error === "LOCAL_RATE_LIMIT")
    ) {
      await prisma.post.update({
        where: { id: post.id },
        data: {
          firstCommentStatus: "scheduled",
          firstCommentDueAt: new Date(Date.now() + 60_000),
          firstCommentResults,
        },
      });
      return { postId: post.id, success: false, status: "scheduled" };
    }

    if (outcome.summary.overallSuccess) {
      await prisma.post.update({
        where: { id: post.id },
        data: {
          firstCommentStatus: "completed",
          firstCommentedAt: new Date(),
          firstCommentResults,
          firstCommentErrorMessage: null,
          firstCommentErrorDetails: Prisma.DbNull,
        },
      });

      return { postId: post.id, success: true, status: "published" };
    }

    await prisma.post.update({
      where: { id: post.id },
      data: {
        firstCommentStatus: "failed",
        firstCommentResults,
        firstCommentErrorMessage: outcome.errorMessage,
        firstCommentErrorDetails: (outcome.errorDetails ?? Prisma.DbNull) as Prisma.InputJsonValue,
      },
    });

    return { postId: post.id, success: false, status: "failed", errorMessage: outcome.errorMessage ?? undefined };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : "Unknown error while posting first comment";

    if (error instanceof PaymentRequiredError) {
      log.info({ ...apiErrorLogPayload(error), postId: post.id }, "Scheduled first comment blocked by billing gate");

      await prisma.post.update({
        where: { id: post.id },
        data: {
          firstCommentStatus: "failed",
          firstCommentErrorMessage: errorMessage,
          firstCommentErrorDetails: sanitizeForJson({
            code: "BILLING_ACCESS_REQUIRED",
            reason: "billing_access_required",
          }) as Prisma.InputJsonValue,
        },
      });

      return { postId: post.id, success: false, status: "blocked", errorMessage };
    }

    log.error({ err: serializeError(error), postId: post.id }, "Scheduled first comment failed before completion");

    await prisma.post.update({
      where: { id: post.id },
      data: {
        firstCommentStatus: "failed",
        firstCommentErrorMessage: errorMessage,
        firstCommentErrorDetails: sanitizeForJson({
          error: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        }) as Prisma.InputJsonValue,
      },
    });

    return { postId: post.id, success: false, status: "failed", errorMessage };
  }
}

const duePostInclude = {
  media: true,
  accountSchedules: { select: { accountId: true, scheduledFor: true } },
  quotePost: {
    select: {
      status: true,
    },
  },
  workspaceReview: {
    select: {
      snapshot: true,
      post: { select: { workspaceId: true } },
    },
  },
  user: {
    select: {
      email: true,
      name: true,
    },
  },
  accounts: {
    select: {
      id: true,
      platform: true,
      platformAccountId: true,
      username: true,
      displayName: true,
      scope: true,
    },
  },
} as const;

// Reuse the scheduler's atomic claim and provider delivery path, restricted
// to this one approved post. A concurrent worker can safely win the claim.
export async function publishWorkspacePostNow(id: string, workspaceReviewId: string) {
  const post = await prisma.post.findFirst({
    where: { id, workspaceReviewId, status: "scheduled", tiktokPaused: false, scheduledFor: { lte: new Date() } },
    include: duePostInclude,
  });
  if (!post) return;
  const now = new Date();
  const publishing = isStaggered(post) ? getDispatchAccounts(post as DuePost, now) : post.accounts;
  if (publishing.some((a) => !isSocialPlatformEnabled(mapPlatformName(a.platform)))) return;
  await publishClaimedPosts(await claimPosts([post as DuePost]));
}

async function dispatchDueScheduledPostsInternal(): Promise<DispatchDuePostsResult> {
  const startedAt = new Date();
  const storageCollectionPromise = collectUnusedStorage().catch((error: unknown) =>
    log.error({ error }, "Storage sweep failed"),
  );
  // Rate history is only needed for the sliding window. Keep a day for diagnostics.
  await prisma.publishAttempt.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 86_400_000) } } });
  await prisma.tikTokUploadInitAttempt.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 86_400_000) } } });
  const now = new Date();

  // Runs concurrently with the dispatch below so a slow provider can't delay
  // due posts; per-account locks prevent races with publish-time refreshes.
  // The sweep never rejects, so this is only awaited for the run summary.
  const credentialRefreshPromise = refreshExpiringConnectedAccounts();

  const [staleRecoveredPosts, staleRecoveredReposts, staleRecoveredFirstComments] = await Promise.all([
    recoverStalePendingPosts(),
    recoverStalePendingReposts(),
    recoverStalePendingFirstComments(),
  ]);

  const [duePosts, dueReposts, dueFirstComments] = (await Promise.all([
    prisma.post.findMany({
      where: {
        status: "scheduled",
        tiktokPaused: false,
        scheduledFor: {
          lte: now,
        },
        // A paused category holds its posts until it is resumed.
        OR: [{ categoryId: null }, { category: { paused: false } }],
      },
      include: duePostInclude,
      orderBy: {
        scheduledFor: "asc",
      },
      take: MAX_POSTS_PER_RUN,
    }),
    prisma.post.findMany({
      where: {
        status: "published",
        repostStatus: "scheduled",
        repostDueAt: {
          lte: now,
        },
      },
      include: {
        user: {
          select: {
            email: true,
            name: true,
          },
        },
        accounts: {
          select: {
            id: true,
            platform: true,
            platformAccountId: true,
            username: true,
            displayName: true,
          },
        },
      },
      orderBy: {
        repostDueAt: "asc",
      },
      take: MAX_POSTS_PER_RUN,
    }),
    prisma.post.findMany({
      where: {
        status: "published",
        firstCommentStatus: "scheduled",
        firstCommentDueAt: {
          lte: now,
        },
      },
      include: {
        user: {
          select: {
            email: true,
            name: true,
          },
        },
        accounts: {
          select: {
            id: true,
            platform: true,
            platformAccountId: true,
            username: true,
            displayName: true,
            scope: true,
          },
        },
      },
      orderBy: {
        firstCommentDueAt: "asc",
      },
      take: MAX_POSTS_PER_RUN,
    }),
  ])) as [DuePost[], DueRepostPost[], DueFirstCommentPost[]];

  if (duePosts[0]?.scheduledFor) {
    recordSchedulerQueueLag("post", now.getTime() - duePosts[0].scheduledFor.getTime());
  }
  if (dueReposts[0]?.repostDueAt) {
    recordSchedulerQueueLag("repost", now.getTime() - dueReposts[0].repostDueAt.getTime());
  }
  if (dueFirstComments[0]?.firstCommentDueAt) {
    recordSchedulerQueueLag("first_comment", now.getTime() - dueFirstComments[0].firstCommentDueAt.getTime());
  }

  const repostTargetsByPostId = new Map(dueReposts.map((post) => [post.id, buildRepostTargets(post)]));
  const firstCommentTargetsByPostId = new Map(
    dueFirstComments.map((post) => [post.id, buildFirstCommentTargets(post)]),
  );
  const duePostIds = new Set(duePosts.map((post) => post.id));
  const dispatchableDuePosts = orderPostsByQuoteDependencies(
    duePosts.filter((post) => {
      const disabledPlatforms = [
        ...new Set(
          getDispatchAccounts(post, now)
            .map((account) => mapPlatformName(account.platform))
            .filter((platform) => !isSocialPlatformEnabled(platform)),
        ),
      ];
      if (disabledPlatforms.length > 0) {
        log.info({ postId: post.id, disabledPlatforms }, "Deferring post for disabled social provider");
        return false;
      }

      const sourceStatus = post.quotePost?.status;
      const sourceIsDueThisRun = !!post.quotePostId && sourceStatus === "scheduled" && duePostIds.has(post.quotePostId);
      const waiting =
        !!post.quotePostId &&
        !!sourceStatus &&
        (["draft", "pending"].includes(sourceStatus) || (sourceStatus === "scheduled" && !sourceIsDueThisRun));
      if (waiting) {
        log.info(
          { postId: post.id, quotePostId: post.quotePostId, sourceStatus },
          "Deferring quote until its source post is published",
        );
      }
      return !waiting;
    }),
  );

  const dispatchableDueReposts = dueReposts.filter((post) => {
    const accountById = new Map(post.accounts.map((account) => [account.id, mapPlatformName(account.platform)]));
    const disabledPlatforms = [
      ...new Set(
        (repostTargetsByPostId.get(post.id) ?? [])
          .map((target) => accountById.get(target.accountId))
          .filter((platform) => platform !== undefined)
          .filter((platform) => !isSocialPlatformEnabled(platform)),
      ),
    ];
    if (disabledPlatforms.length > 0) {
      log.info({ postId: post.id, disabledPlatforms }, "Deferring repost for disabled social provider");
      return false;
    }
    return true;
  });

  const dispatchableDueFirstComments = dueFirstComments.filter((post) => {
    const accountById = new Map(post.accounts.map((account) => [account.id, mapPlatformName(account.platform)]));
    const disabledPlatforms = [
      ...new Set(
        (firstCommentTargetsByPostId.get(post.id) ?? [])
          .map((target) => accountById.get(target.accountId))
          .filter((platform) => platform !== undefined)
          .filter((platform) => !isSocialPlatformEnabled(platform)),
      ),
    ];
    if (disabledPlatforms.length > 0) {
      log.info({ postId: post.id, disabledPlatforms }, "Deferring first comment for disabled social provider");
      return false;
    }
    return true;
  });

  if (duePosts.length === 0 && dueReposts.length === 0 && dueFirstComments.length === 0) {
    const [credentialRefresh] = await Promise.all([credentialRefreshPromise, storageCollectionPromise]);
    return {
      startedAt: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      processedPosts: 0,
      publishedPosts: 0,
      failedPosts: 0,
      blockedPosts: 0,
      skippedPosts: 0,
      staleRecoveredPosts,
      credentialRefresh: {
        checked: credentialRefresh.checked,
        failed: credentialRefresh.failed,
        refreshed: credentialRefresh.refreshed,
        skipped: credentialRefresh.skipped,
      },
      processedReposts: 0,
      completedReposts: 0,
      failedReposts: 0,
      blockedReposts: 0,
      skippedReposts: 0,
      staleRecoveredReposts,
      processedFirstComments: 0,
      completedFirstComments: 0,
      failedFirstComments: 0,
      blockedFirstComments: 0,
      skippedFirstComments: 0,
      staleRecoveredFirstComments,
      platformSummary: [],
      postResults: [],
      repostResults: [],
      firstCommentResults: [],
    };
  }

  const uniquePlatforms = [
    ...new Set<string>([
      ...dispatchableDuePosts.flatMap((post) =>
        (isStaggered(post) ? getDispatchAccounts(post, now) : post.accounts).map((account) =>
          mapPlatformName(account.platform),
        ),
      ),
      ...dispatchableDueReposts.flatMap((post) => {
        const accountById = new Map(post.accounts.map((account) => [account.id, mapPlatformName(account.platform)]));
        return (repostTargetsByPostId.get(post.id) ?? [])
          .map((target) => accountById.get(target.accountId))
          .filter((platform) => platform !== undefined);
      }),
      ...dispatchableDueFirstComments.flatMap((post) => {
        const accountById = new Map(post.accounts.map((account) => [account.id, mapPlatformName(account.platform)]));
        return (firstCommentTargetsByPostId.get(post.id) ?? [])
          .map((target) => accountById.get(target.accountId))
          .filter((platform) => platform !== undefined);
      }),
    ]),
  ];

  const platformBudgets = new Map<string, { sent: number; availableSlots: number; rateLimit: PlatformRateLimit }>();

  await Promise.all(
    uniquePlatforms.map(async (platform) => {
      const rateLimit = getRateLimit(platform);
      const alreadySent = await getSentCountForPlatform(platform, rateLimit.intervalMinutes);
      const availableSlots = Math.max(0, rateLimit.maxPosts - alreadySent);

      platformBudgets.set(platform, {
        sent: 0,
        availableSlots,
        rateLimit,
      });
    }),
  );

  const postsToProcess: DuePost[] = [];
  const postsToProcessIds = new Set<string>();
  const repostsToProcess: DueRepostPost[] = [];
  const firstCommentsToProcess: DueFirstCommentPost[] = [];
  const skippedByPlatform = new Map<string, number>();

  for (const post of dispatchableDuePosts) {
    if (post.quotePostId && post.quotePost?.status === "scheduled" && !postsToProcessIds.has(post.quotePostId)) {
      log.info(
        { postId: post.id, quotePostId: post.quotePostId },
        "Quote source could not be dispatched in this run — deferring quote",
      );
      continue;
    }

    const dispatchAccounts = getDispatchAccounts(post, now);
    const platforms = [...new Set(dispatchAccounts.map((account) => mapPlatformName(account.platform)))];

    const succeeded = getSucceededAccountIds(post.accountResults as AccountResultsMap | undefined);
    const checkpoints = await prisma.publishCheckpoint.findMany({
      where: { postId: post.id, operation: "post", state: "succeeded" },
      select: { accountId: true, segment: true },
    });
    const overrides = post.accountOverrides as AccountOverridesMap | undefined;
    const costFor = (platform: string) => {
      const cost = dispatchAccounts
        .filter((account) => mapPlatformName(account.platform) === platform && !succeeded.has(account.id))
        .reduce((sum, account) => {
          const segmentCount = isThreadCapable(platform)
            ? 1 + (overrides?.[account.id]?.thread ?? post.thread ?? []).length
            : 1;
          const completed = checkpoints.filter(
            (checkpoint) => checkpoint.accountId === account.id && checkpoint.segment < segmentCount,
          ).length;
          return sum + Math.max(0, segmentCount - completed);
        }, 0);
      // Long threads make bounded progress across windows; the durable per-operation
      // reservation is authoritative even when other processes consume capacity.
      return Math.min(getRateLimit(platform).maxPosts, cost);
    };

    const canSend = platforms.every((platform) => {
      const budget = platformBudgets.get(platform);
      return !!budget && budget.availableSlots - budget.sent >= costFor(platform);
    });

    if (!canSend) {
      for (const platform of platforms) {
        const budget = platformBudgets.get(platform);
        if (!budget || budget.availableSlots - budget.sent < costFor(platform)) {
          skippedByPlatform.set(platform, (skippedByPlatform.get(platform) ?? 0) + 1);
        }
      }
      continue;
    }

    postsToProcess.push(post);
    postsToProcessIds.add(post.id);
    for (const platform of platforms) {
      const budget = platformBudgets.get(platform);
      if (budget) {
        budget.sent += costFor(platform);
      }
    }
  }

  for (const post of dispatchableDueReposts) {
    const targets = repostTargetsByPostId.get(post.id) ?? [];
    const accountById = new Map(post.accounts.map((account) => [account.id, mapPlatformName(account.platform)]));
    const costs = new Map<string, number>();

    const completed = await prisma.publishCheckpoint.findMany({
      where: { postId: post.id, operation: "repost", state: "succeeded" },
      select: { accountId: true },
    });
    for (const target of targets) {
      if (completed.some((checkpoint) => checkpoint.accountId === target.accountId)) continue;
      const platform = accountById.get(target.accountId);
      if (platform) {
        costs.set(platform, Math.min(getRateLimit(platform).maxPosts, (costs.get(platform) ?? 0) + 1));
      }
    }

    // No billable targets (e.g. the only repost-capable account lost its
    // publish result): enqueue so dispatchAutoRepost can settle it to
    // "not_applicable" without consuming any rate-limit budget. Every real
    // target maps to an account in post.accounts, so a non-empty target set
    // always produces costs above.
    if (costs.size === 0) {
      repostsToProcess.push(post);
      continue;
    }

    const canSend = [...costs].every(([platform, cost]) => {
      const budget = platformBudgets.get(platform);
      return !!budget && budget.availableSlots - budget.sent >= cost;
    });

    if (!canSend) {
      for (const [platform, cost] of costs) {
        const budget = platformBudgets.get(platform);
        if (!budget || budget.availableSlots - budget.sent < cost) {
          skippedByPlatform.set(platform, (skippedByPlatform.get(platform) ?? 0) + 1);
        }
      }
      continue;
    }

    repostsToProcess.push(post);
    for (const [platform, cost] of costs) {
      const budget = platformBudgets.get(platform);
      if (budget) {
        budget.sent += cost;
      }
    }
  }

  for (const post of dispatchableDueFirstComments) {
    const targets = firstCommentTargetsByPostId.get(post.id) ?? [];
    const accountById = new Map(post.accounts.map((account) => [account.id, mapPlatformName(account.platform)]));
    const costs = new Map<string, number>();

    const completed = await prisma.publishCheckpoint.findMany({
      where: { postId: post.id, operation: "first_comment", state: "succeeded" },
      select: { accountId: true },
    });
    for (const target of targets) {
      if (completed.some((checkpoint) => checkpoint.accountId === target.accountId)) continue;
      const platform = accountById.get(target.accountId);
      if (platform) {
        costs.set(platform, Math.min(getRateLimit(platform).maxPosts, (costs.get(platform) ?? 0) + 1));
      }
    }

    if (costs.size === 0) {
      firstCommentsToProcess.push(post);
      continue;
    }

    const canSend = [...costs].every(([platform, cost]) => {
      const budget = platformBudgets.get(platform);
      return !!budget && budget.availableSlots - budget.sent >= cost;
    });

    if (!canSend) {
      for (const [platform, cost] of costs) {
        const budget = platformBudgets.get(platform);
        if (!budget || budget.availableSlots - budget.sent < cost) {
          skippedByPlatform.set(platform, (skippedByPlatform.get(platform) ?? 0) + 1);
        }
      }
      continue;
    }

    firstCommentsToProcess.push(post);
    for (const [platform, cost] of costs) {
      const budget = platformBudgets.get(platform);
      if (budget) {
        budget.sent += cost;
      }
    }
  }

  const claimedPosts = await claimPosts(postsToProcess);
  const claimedReposts = await claimReposts(repostsToProcess);
  const claimedFirstComments = await claimFirstComments(firstCommentsToProcess);

  const [postResults, repostResults, firstCommentResults] = await Promise.all([
    publishClaimedPosts(claimedPosts),
    Promise.all(claimedReposts.map((post) => dispatchAutoRepost(post))),
    Promise.all(claimedFirstComments.map((post) => dispatchScheduledFirstComment(post))),
  ]);

  const publishedPosts = postResults.filter((result) => result.status === "published").length;
  const failedPosts = postResults.filter((result) => result.status === "failed").length;
  const blockedPosts = postResults.filter((result) => result.status === "blocked").length;
  const completedReposts = repostResults.filter((result) => result.success).length;
  const failedReposts = repostResults.filter((result) => result.status === "failed").length;
  const blockedReposts = repostResults.filter((result) => result.status === "blocked").length;
  const completedFirstComments = firstCommentResults.filter((result) => result.success).length;
  const failedFirstComments = firstCommentResults.filter((result) => result.status === "failed").length;
  const blockedFirstComments = firstCommentResults.filter((result) => result.status === "blocked").length;

  const actualAttempts = await prisma.publishAttempt.groupBy({
    by: ["platform"],
    where: {
      createdAt: { gte: startedAt },
      postId: { in: [...claimedPosts, ...claimedReposts, ...claimedFirstComments].map((post) => post.id) },
    },
    _count: true,
  });
  const platformSummary: DispatchPlatformSummary[] = uniquePlatforms
    .map((platform) => {
      const budget = platformBudgets.get(platform);
      if (!budget) {
        return null;
      }

      return {
        platform,
        sent: actualAttempts.find((attempt) => attempt.platform === platform)?._count ?? 0,
        availableSlots: budget.availableSlots,
        queued: skippedByPlatform.get(platform) ?? 0,
        rateLimit: budget.rateLimit,
      };
    })
    .filter((value): value is DispatchPlatformSummary => value !== null)
    .sort((left, right) => left.platform.localeCompare(right.platform));

  const [credentialRefresh] = await Promise.all([credentialRefreshPromise, storageCollectionPromise]);
  const finishedAt = new Date();

  log.info(
    {
      duePosts: duePosts.length,
      dueReposts: dueReposts.length,
      dueFirstComments: dueFirstComments.length,
      processedPosts: claimedPosts.length,
      processedReposts: claimedReposts.length,
      processedFirstComments: claimedFirstComments.length,
      skippedPosts: duePosts.length - claimedPosts.length,
      skippedReposts: dueReposts.length - claimedReposts.length,
      skippedFirstComments: dueFirstComments.length - claimedFirstComments.length,
      staleRecoveredPosts,
      credentialRefresh: {
        checked: credentialRefresh.checked,
        failed: credentialRefresh.failed,
        refreshed: credentialRefresh.refreshed,
        skipped: credentialRefresh.skipped,
      },
      staleRecoveredReposts,
      staleRecoveredFirstComments,
      publishedPosts,
      failedPosts,
      blockedPosts,
      completedReposts,
      failedReposts,
      blockedReposts,
      completedFirstComments,
      failedFirstComments,
      blockedFirstComments,
      platformSummary,
    },
    "Scheduled posts dispatch completed",
  );

  return {
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    processedPosts: claimedPosts.length,
    publishedPosts,
    failedPosts,
    blockedPosts,
    skippedPosts: duePosts.length - claimedPosts.length,
    staleRecoveredPosts,
    credentialRefresh: {
      checked: credentialRefresh.checked,
      failed: credentialRefresh.failed,
      refreshed: credentialRefresh.refreshed,
      skipped: credentialRefresh.skipped,
    },
    processedReposts: claimedReposts.length,
    completedReposts,
    failedReposts,
    blockedReposts,
    skippedReposts: dueReposts.length - claimedReposts.length,
    staleRecoveredReposts,
    processedFirstComments: claimedFirstComments.length,
    completedFirstComments,
    failedFirstComments,
    blockedFirstComments,
    skippedFirstComments: dueFirstComments.length - claimedFirstComments.length,
    staleRecoveredFirstComments,
    platformSummary,
    postResults,
    repostResults,
    firstCommentResults,
  };
}

export async function dispatchDueScheduledPosts(): Promise<DispatchDuePostsResult> {
  try {
    const result = await withScheduledDispatch(dispatchDueScheduledPostsInternal);
    try {
      const { continueRepeats } = await import("./continue-repeats");
      await continueRepeats();
    } catch (error) {
      log.error({ error }, "Repeat scheduling failed");
    }
    return result;
  } finally {
    // Send after publishing/refresh checks so this run's disconnects are included.
    await Promise.all([dispatchDisconnectNotifications(), dispatchBillingNotifications()]);
  }
}
