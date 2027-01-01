import type { PostingResult } from "@/lib/posting";

// Meta marks these specific download timeouts non-transient. A new, unpublished
// container can fetch the asset again. Never infer this from a timeout message.
export function metaDownloadTimeout(result: PostingResult): boolean {
  if (result.success || result.error !== "PREPARATION_ERROR") return false;
  const details = result.details as
    | {
        httpStatus?: number;
        phase?: string;
        stage?: string;
        error?: { code?: number; error_subcode?: number };
      }
    | undefined;
  if (details?.httpStatus !== 400 || details.error?.error_subcode !== 2_207_003) return false;
  if (result.platform === "instagram") return details.phase === "create_media" && details.error.code === -2;
  return (
    result.platform === "threads" &&
    details.error.code === 1 &&
    (details.stage === "create_child" || details.stage === "create_parent")
  );
}

function errorDetailsRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

// These two operations create unpublished containers. Never infer safety
// from a timeout alone, especially when media_publish may have been sent.
export function transientInstagramCreationFailure(result: PostingResult): boolean {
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

export function instagramProcessingFailure(result: PostingResult): boolean {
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

export function isMetaMediaRetry(result: PostingResult): boolean {
  // Only the first failed placement carries its diagnostics. A second failure
  // could be an ambiguous publish, so leave that combination for review.
  if (result.placementResults && result.placementResults.filter((item) => !item.success).length > 1) return false;
  return (
    !result.success &&
    (metaDownloadTimeout(result) || transientInstagramCreationFailure(result) || instagramProcessingFailure(result))
  );
}
