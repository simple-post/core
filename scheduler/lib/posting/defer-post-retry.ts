import { type Prisma } from "@prisma/client";
import { getThreadsVideoProcessing } from "@simple-post/sdk";

import type { PostingResult } from "@/lib/posting";
import { prisma } from "@/lib/prisma";
import { sanitizeForJson } from "@/lib/utils/errors";

import { tikTokMediaPreparationFailureCode, tikTokProcessingFailureCode } from "./tiktok-recovery";

const RETRY_DELAY_MS = 60_000;
const MAX_MEDIA_RETRIES = 3;

function errorDetailsRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function getDeferredAccountIds(errorDetails: unknown): Set<string> | undefined {
  const ids = errorDetailsRecord(errorDetails).retryAccountIds;
  if (Array.isArray(ids) && ids.length > 0 && ids.every((id) => typeof id === "string")) return new Set(ids);
}

export function mergeDeferredFailures(errorDetails: unknown, results: PostingResult[]): PostingResult[] {
  const previous = errorDetailsRecord(errorDetails).failedPlatforms;
  const attemptedIds = new Set(results.map((result) => result.accountId));
  const unattempted = Array.isArray(previous)
    ? (previous as PostingResult[]).filter((result) => !attemptedIds.has(result.accountId))
    : [];
  return [...unattempted, ...results.filter((result) => !result.success)];
}

function instagramProcessingFailure(result: PostingResult): boolean {
  if (result.platform !== "instagram" || result.error !== "PREPARATION_ERROR") return false;
  const details = result.details;
  if (!details || typeof details !== "object" || Array.isArray(details)) return false;
  const { phase, statusCode, containerId } = details as Record<string, unknown>;
  // Only terminal container failures before media_publish may start a fresh upload.
  // Generic API errors, timeouts and uncertain publishing outcomes are excluded.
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
  const otherRetries = failures.filter(
    (result) =>
      (result.platform === "tiktok" &&
        (result.error === "LOCAL_RATE_LIMIT" ||
          tikTokProcessingFailureCode(result) ||
          tikTokMediaPreparationFailureCode(result))) ||
      instagramProcessingFailure(result) ||
      (result.error === "LOCAL_RATE_LIMIT" && deferredAccounts?.has(result.accountId)),
  );
  if (failures.length === 0 || (!hasThreadsChecks && otherRetries.length !== failures.length)) return false;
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
      message: "Instagram could not process the media.",
      key: "instagramProcessingRetryCount",
      applies: otherRetries.some((result) => instagramProcessingFailure(result)),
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
  if (!hasThreadsChecks && exhausted) return false;
  // A continuation can coexist with a definitive failure or an uncertain
  // publish on another destination. Only the eligible account IDs run again.
  const retryAccountIds =
    hasThreadsChecks || deferredAccounts
      ? [...threadsChecks, ...remainingOtherRetries].map(({ accountId }) => accountId)
      : undefined;
  const retryAt = threadsChecks.reduce(
    (earliest, { nextCheckAt }) => Math.min(earliest, nextCheckAt),
    remainingOtherRetries.length > 0 ? Date.now() + RETRY_DELAY_MS : Infinity,
  );
  await prisma.post.update({
    where: { id: postId },
    data: {
      status: "scheduled",
      tiktokRetryApproved,
      scheduledFor: new Date(retryAt),
      errorMessage: hasThreadsChecks
        ? "Threads is still processing the video. SimplePost will check the same container again."
        : mediaRetries.length > 0
          ? mediaRetries
              .map(
                ({ message, count }) => `${message} Retry ${count} of ${MAX_MEDIA_RETRIES} is scheduled in one minute.`,
              )
              .join(" ")
          : deferredAccounts
            ? "Queued — waiting for publishing capacity. Another attempt is scheduled in one minute."
            : "Queued — waiting for TikTok's request limit. Another attempt is scheduled in one minute.",
      errorDetails: sanitizeForJson({
        ...previous,
        failedPlatforms: retryAccountIds ? mergeDeferredFailures(previous, results) : failures,
        retryAccountIds,
        ...Object.fromEntries(mediaRetries.map(({ key, count }) => [key, count])),
      }) as Prisma.InputJsonValue,
      accountResults: sanitizeForJson(accountResults) as Prisma.InputJsonValue,
      threadResults: sanitizeForJson(threadResults) as Prisma.InputJsonValue,
      repostStatus: "not_applicable",
      repostDueAt: null,
    },
  });
  return true;
}
