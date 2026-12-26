import { ApiResponseError } from "@/lib/utils/api-response-error";

import type { PlacementResult } from "@simple-post/sdk";

export interface PostingProgressResult {
  accountId: string;
  platform: string;
  accountName?: string;
  instagramPhoto?: boolean;
  success?: boolean;
  uncertain?: boolean;
  error?: string;
  postUrl?: string;
  postId?: string;
  message?: string;
  details?: unknown;
  placementResults?: PlacementResult[];
  threadResults?: Array<{
    index: number;
    success: boolean;
    postId?: string;
    postUrl?: string;
    error?: string;
    message?: string;
    details?: unknown;
  }>;
}

// The stream can complete successfully while the provider outcome is still
// unknown. A failed placement can also mask another placement's uncertainty.
export function isUncertainPostingResult(
  result: Pick<PostingProgressResult, "uncertain" | "error" | "placementResults" | "threadResults">,
): boolean {
  const unknown = (entry: { error?: string }) => entry.error === "PUBLISH_OUTCOME_UNKNOWN";
  return Boolean(
    result.uncertain ||
    unknown(result) ||
    result.placementResults?.some(unknown) ||
    result.threadResults?.some(unknown),
  );
}

// Capture the submitted media before the composer clears on success.
export function isInstagramPhoto(platform: string, media: readonly { type: string }[]) {
  return platform === "instagram" && media.length > 0 && media.every((item) => item.type === "image");
}

export function mergePostingProgressResult(
  current: PostingProgressResult[],
  result: PostingProgressResult,
): PostingProgressResult[] {
  const existing = current.find((entry) => entry.accountId === result.accountId);
  if (!existing) return [...current, result];

  return current.map((entry) =>
    entry.accountId === result.accountId
      ? {
          ...entry,
          ...result,
          accountName: result.accountName ?? entry.accountName,
        }
      : entry,
  );
}

export function mergePostingProgressResults(
  current: PostingProgressResult[],
  results: PostingProgressResult[],
): PostingProgressResult[] {
  return results.reduce((merged, result) => mergePostingProgressResult(merged, result), current);
}

export function postingOutcomeUncertain(error: unknown): boolean {
  return !(error instanceof ApiResponseError && error.status >= 400 && error.status < 500);
}

export function failPendingPostingResults(
  current: PostingProgressResult[],
  message: string,
  uncertain = false,
): PostingProgressResult[] {
  return current.map((result) =>
    result.success === undefined
      ? { ...result, success: false, error: message, ...(uncertain ? { uncertain: true } : {}) }
      : result,
  );
}
