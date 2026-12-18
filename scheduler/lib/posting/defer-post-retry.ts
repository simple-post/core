import { type Prisma } from "@prisma/client";
import { getThreadsVideoProcessing } from "@simple-post/sdk";

import type { PostingResult } from "@/lib/posting";
import { prisma } from "@/lib/prisma";
import { sanitizeForJson } from "@/lib/utils/errors";

import { tikTokMediaPreparationFailureCode, tikTokProcessingFailureCode } from "./tiktok-recovery";

const RETRY_DELAY_MS = 60_000;
const INSTAGRAM_CREATION_DELAYS_MINUTES = [1, 5, 15] as const;
const MAX_MEDIA_RETRIES = 3;

function errorDetailsRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function getDeferredAccountIds(errorDetails: unknown): Set<string> | undefined {
  const ids = errorDetailsRecord(errorDetails).retryAccountIds;
  if (Array.isArray(ids) && ids.length > 0 && ids.every((id) => typeof id === "string")) return new Set(ids);
}

/**
 * Per-account retry times (epoch ms) of a staggered post's deferred accounts,
 * stored next to `retryAccountIds` as `retryAccountTimes: { accountId: iso }`.
 * An account without a stored time is treated as due.
 */
export function getDeferredAccountTimes(errorDetails: unknown): Map<string, number> {
  const stored = errorDetailsRecord(errorDetailsRecord(errorDetails).retryAccountTimes);
  const times = new Map<string, number>();
  for (const [accountId, value] of Object.entries(stored)) {
    const at = typeof value === "string" ? Date.parse(value) : Number.NaN;
    if (Number.isFinite(at)) times.set(accountId, at);
  }
  return times;
}

function retryTimesRecord(times: Map<string, number>, accountIds: string[]): Record<string, string> {
  return Object.fromEntries(
    accountIds.flatMap((accountId) => {
      const at = times.get(accountId);
      return at === undefined ? [] : [[accountId, new Date(at).toISOString()]];
    }),
  );
}

/** `errorDetails` fields that record which accounts wait for a retry and when each is due. */
export function retryAccountFields(
  accountIds: string[],
  times: Map<string, number>,
): { retryAccountIds: string[]; retryAccountTimes: Record<string, string> } {
  const unique = [...new Set(accountIds)];
  return { retryAccountIds: unique, retryAccountTimes: retryTimesRecord(times, unique) };
}

export function mergeDeferredFailures(errorDetails: unknown, results: PostingResult[]): PostingResult[] {
  const previous = errorDetailsRecord(errorDetails).failedPlatforms;
  const attemptedIds = new Set(results.map((result) => result.accountId));
  const unattempted = Array.isArray(previous)
    ? (previous as PostingResult[]).filter((result) => !attemptedIds.has(result.accountId))
    : [];
  return [...unattempted, ...results.filter((result) => !result.success)];
}

// These two operations create unpublished containers. Never infer safety
// from a timeout alone, especially when media_publish may have been sent.
function transientInstagramCreationFailure(result: PostingResult): boolean {
  if (result.platform !== "instagram" || result.error !== "PREPARATION_ERROR") return false;
  const { phase, httpStatus, networkCode, error } = errorDetailsRecord(result.details);
  if (phase !== "create_media" && phase !== "create_carousel") return false;
  const provider = errorDetailsRecord(error);
  if (provider.code === 190 || provider.error_subcode === 2_207_051 || provider.is_transient === false) return false;
  if (httpStatus !== undefined) {
    return typeof httpStatus === "number" && [408, 500, 502, 503, 504].includes(httpStatus);
  }
  return (
    typeof networkCode === "string" &&
    ["ECONNABORTED", "ETIMEDOUT", "ECONNRESET", "EAI_AGAIN", "ERR_NETWORK"].includes(networkCode)
  );
}

function instagramProcessingFailure(result: PostingResult): boolean {
  if (result.platform !== "instagram" || result.error !== "PREPARATION_ERROR") return false;
  const details = result.details;
  if (!details || typeof details !== "object" || Array.isArray(details)) return false;
  const { phase, statusCode, containerId } = details as Record<string, unknown>;
  // Once processing starts, require a confirmed terminal container state.
  return (
    phase === "processing" &&
    (statusCode === "ERROR" || statusCode === "EXPIRED") &&
    typeof containerId === "string" &&
    containerId.length > 0
  );
}

/** Shared by immediate and scheduled publishing; never replay an uncertain result. */
export async function deferPostRetry(
  postId: string,
  results: PostingResult[],
  accountResults: unknown,
  threadResults: unknown,
  tiktokRetryApproved = false,
  previousErrorDetails?: unknown,
  options: {
    /** Always record `retryAccountIds` so only the retried accounts publish next (staggered posts). */
    trackRetryAccounts?: boolean;
    /**
     * Never schedule the retry later than this (the next staggered account's
     * time, or the earliest retry of another deferred account).
     */
    notLaterThan?: Date | null;
    /** Deferred accounts that were not part of this batch because their own retry time has not arrived. */
    carriedRetries?: Map<string, number>;
  } = {},
) {
  const failures = results.filter((result) => !result.success);
  const previous = errorDetailsRecord(previousErrorDetails);
  const deferredAccounts = getDeferredAccountIds(previous);
  const threadsChecks = failures.flatMap((result) => {
    const processing =
      result.platform === "threads" && result.error === "PREPARATION_ERROR"
        ? getThreadsVideoProcessing(result.details)
        : undefined;
    return processing ? [{ accountId: result.accountId, nextCheckAt: processing.nextCheckAt }] : [];
  });
  const hasThreadsChecks = threadsChecks.length > 0;
  const hasCreationFailure = failures.some((result) => transientInstagramCreationFailure(result));
  // An earlier Threads check or TikTok retry can finish while Instagram is
  // waiting. Carry its original deadline without consuming another attempt.
  const waiting = errorDetailsRecord(previous.waitingInstagram);
  const waitingIds = Array.isArray(waiting.accountIds)
    ? waiting.accountIds.filter(
        (id): id is string => typeof id === "string" && !results.some((r) => r.accountId === id),
      )
    : [];
  const waitingAt =
    waitingIds.length > 0 && typeof waiting.retryAt === "number" && Number.isSafeInteger(waiting.retryAt)
      ? waiting.retryAt
      : Infinity;
  const otherRetries = failures.filter(
    (result) =>
      (result.platform === "tiktok" &&
        (result.error === "LOCAL_RATE_LIMIT" ||
          tikTokProcessingFailureCode(result) ||
          tikTokMediaPreparationFailureCode(result))) ||
      transientInstagramCreationFailure(result) ||
      instagramProcessingFailure(result) ||
      (result.error === "LOCAL_RATE_LIMIT" && deferredAccounts?.has(result.accountId)),
  );
  if (
    waitingAt === Infinity &&
    (failures.length === 0 || (!hasThreadsChecks && otherRetries.length !== failures.length))
  )
    return false;
  const tikTokPreparationFailed = otherRetries.some((result) => tikTokMediaPreparationFailureCode(result));
  const mediaRetries = [
    {
      message: tikTokPreparationFailed
        ? "SimplePost could not load the media for TikTok."
        : "TikTok could not process the media.",
      key: "tiktokProcessingRetryCount",
      applies: tikTokPreparationFailed || otherRetries.some((result) => tikTokProcessingFailureCode(result)),
    },
    {
      message: hasCreationFailure ? "Instagram could not create the media." : "Instagram could not process the media.",
      key: "instagramProcessingRetryCount",
      applies: hasCreationFailure || otherRetries.some((result) => instagramProcessingFailure(result)),
    },
  ]
    .filter(({ applies }) => applies)
    .map(({ message, key }) => {
      const storedCount = previous[key];
      const count =
        typeof storedCount === "number" && Number.isSafeInteger(storedCount) && storedCount > 0 ? storedCount : 0;
      return { message, key, count: count + 1 };
    });
  const exhausted = mediaRetries.some(({ count }) => count > MAX_MEDIA_RETRIES);
  const remainingOtherRetries = exhausted ? [] : otherRetries;
  if (!hasThreadsChecks && exhausted && waitingAt === Infinity) return false;
  const now = Date.now();
  const instagramCount = mediaRetries.find(({ key }) => key === "instagramProcessingRetryCount")?.count;
  const minutes =
    hasCreationFailure && instagramCount ? INSTAGRAM_CREATION_DELAYS_MINUTES[instagramCount - 1] : undefined;
  const instagramAt = minutes && !exhausted ? now + minutes * RETRY_DELAY_MS : waitingAt;
  // Instagram destinations share a retry budget. Keep them together when
  // a carousel and a terminal processing failure occur on the same post.
  const instagramIds =
    minutes && !exhausted
      ? remainingOtherRetries.filter((r) => r.platform === "instagram").map((r) => r.accountId)
      : waitingIds;
  const regular = remainingOtherRetries.filter((r) => !instagramIds.includes(r.accountId));
  const otherAt = threadsChecks.reduce(
    (earliest, { nextCheckAt }) => Math.min(earliest, nextCheckAt),
    regular.length > 0 ? now + RETRY_DELAY_MS : Infinity,
  );
  const retryAt = Math.min(instagramAt, otherAt);
  const waitingInstagram =
    instagramAt > retryAt && instagramAt !== Infinity ? { accountIds: instagramIds, retryAt: instagramAt } : undefined;
  const retryTimes = new Map<string, number>([
    ...regular.map((result): [string, number] => [result.accountId, now + RETRY_DELAY_MS]),
    ...(waitingInstagram ? [] : instagramIds).map((accountId): [string, number] => [accountId, instagramAt]),
    ...threadsChecks.map(({ accountId, nextCheckAt }): [string, number] => [accountId, nextCheckAt]),
  ]);
  const carried = options.trackRetryAccounts ? (options.carriedRetries ?? new Map<string, number>()) : new Map();
  for (const [accountId, at] of carried) if (!retryTimes.has(accountId)) retryTimes.set(accountId, at);
  const retryAccountIds =
    hasThreadsChecks || deferredAccounts || instagramAt !== Infinity || options.trackRetryAccounts
      ? [
          ...[...threadsChecks, ...regular].map(({ accountId }) => accountId),
          ...(waitingInstagram ? [] : instagramIds),
          ...carried.keys(),
        ]
      : undefined;
  const delay = minutes && minutes > 1 ? `${minutes} minutes` : "one minute";
  await prisma.post.update({
    where: { id: postId },
    data: {
      status: "scheduled",
      tiktokRetryApproved,
      scheduledFor: new Date(options.notLaterThan ? Math.min(retryAt, options.notLaterThan.getTime()) : retryAt),
      errorMessage:
        waitingAt !== Infinity && !waitingInstagram
          ? "Instagram media preparation will be retried."
          : hasThreadsChecks
            ? "Threads is still processing the video. SimplePost will check the same container again."
            : mediaRetries.length > 0
              ? mediaRetries
                  .map(
                    ({ message, count, key }) =>
                      `${message} Retry ${count} of ${MAX_MEDIA_RETRIES} is scheduled in ${key === "instagramProcessingRetryCount" ? delay : "one minute"}.`,
                  )
                  .join(" ")
              : deferredAccounts
                ? "Queued — waiting for publishing capacity. Another attempt is scheduled in one minute."
                : "Queued — waiting for TikTok's request limit. Another attempt is scheduled in one minute.",
      errorDetails: sanitizeForJson({
        ...previous,
        failedPlatforms: retryAccountIds ? mergeDeferredFailures(previous, results) : failures,
        retryAccountIds: retryAccountIds && [...new Set(retryAccountIds)],
        // Per-account retry times let a staggered post leave a deferred account alone until its own time.
        retryAccountTimes:
          options.trackRetryAccounts && retryAccountIds ? retryTimesRecord(retryTimes, retryAccountIds) : undefined,
        waitingInstagram,
        ...Object.fromEntries(mediaRetries.map(({ key, count }) => [key, count])),
      }) as Prisma.InputJsonValue,
      accountResults: sanitizeForJson(accountResults) as Prisma.InputJsonValue,
      threadResults: sanitizeForJson(threadResults) as Prisma.InputJsonValue,
      repostStatus: "not_applicable",
      repostDueAt: null,
      firstCommentStatus: "not_applicable",
      firstCommentDueAt: null,
    },
  });
  return true;
}
