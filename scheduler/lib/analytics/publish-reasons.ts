/**
 * Publish failures usually carry a PostErrorType code, but some paths return a provider or
 * exception message instead. Messages are never stored; they are mapped to a bounded code.
 */
const CODE = /^[A-Z][A-Z0-9_]{1,60}$/;
const MESSAGE_CODES: Array<[RegExp, string]> = [
  [/rate.?limit|too many requests|\b429\b|quota/i, "RATE_LIMIT_ERROR"],
  [/timed? ?out|timeout|ETIMEDOUT|ECONNRESET|socket hang up|network/i, "NETWORK_ERROR"],
  [/credential|token|unauthori[sz]ed|\b401\b|reconnect|permission|forbidden|\b403\b/i, "CREDENTIALS_ERROR"],
  [/media|image|video|upload|file size|aspect ratio|duration/i, "MEDIA_ERROR"],
  [/duplicate/i, "DUPLICATE_CONTENT"],
  [/too long|character|length|invalid|validation/i, "INVALID_CONTENT"],
  [/skipped due to earlier failure/i, "SKIPPED_AFTER_FAILURE"],
  [/no segments/i, "INVALID_CONTENT"],
];

export function publishReasonCode(result: { success: boolean; error?: string | null }): string | undefined {
  if (result.success && (!result.error || result.error === "NO_ERROR")) return undefined;
  const error = result.error?.trim();
  if (!error) return "UNKNOWN_ERROR";
  if (CODE.test(error)) return error;
  return MESSAGE_CODES.find(([pattern]) => pattern.test(error))?.[1] ?? "UNCLASSIFIED_ERROR";
}
