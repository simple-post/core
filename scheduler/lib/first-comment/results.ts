import { getPostingSummary, type PostingResult } from "@/lib/posting";
import { toAccountResultsMap } from "@/lib/posting/account-results";
import { sanitizeForJson } from "@/lib/utils/errors";
import type { AccountResultsMap } from "@/types";

export interface FirstCommentOutcome {
  summary: ReturnType<typeof getPostingSummary>;
  /** Per-account comment results, sanitized for JSON persistence. */
  firstCommentResults: AccountResultsMap;
  /** Non-null only when one or more comments failed. */
  errorMessage: string | null;
  /** Sanitized `{ failedPlatforms }` payload, non-null only on failure. */
  errorDetails: Record<string, unknown> | null;
}

export function summarizeFirstCommentOutcome(results: PostingResult[]): FirstCommentOutcome {
  const summary = getPostingSummary(results);
  const firstCommentResults = sanitizeForJson(toAccountResultsMap(results)) as AccountResultsMap;

  if (summary.overallSuccess) {
    return { summary, firstCommentResults, errorMessage: null, errorDetails: null };
  }

  const failedResults = results.filter((result) => !result.success);
  const errorMessage =
    failedResults.length === 1
      ? failedResults[0].message || failedResults[0].error || "Unknown first comment error"
      : `Failed to post first comment on ${failedResults.length} platform(s)`;

  const errorDetails = sanitizeForJson({
    failedPlatforms: failedResults.map((result) => ({
      accountId: result.accountId,
      platform: result.platform,
      error: result.error,
      message: result.message,
      details: result.details,
    })),
  }) as Record<string, unknown>;

  return { summary, firstCommentResults, errorMessage, errorDetails };
}
