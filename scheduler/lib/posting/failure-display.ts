import { getPlatformById } from "@/components/visual/platforms";
import type { SourceCopy } from "@/lib/i18n/source-copy";

export interface PublishFailure {
  accountId?: string;
  platform?: string;
  message?: string;
  error?: string;
}

export interface FailureReason {
  platform: string | null;
  platformName: string | null;
  /** What went wrong, in plain words. */
  text: string;
  /** The network's own words, when `text` replaces them. Useful for support. */
  detail: string | null;
}

/** Text written for the network's developers, such as "(#100) Param location_id is not …". */
const RAW_PROVIDER_TEXT =
  /^\s*[{[]|\(#\d+\)|\bparam(eter)?\b|\bOAuth|\bHTTP \d{3}|status code \d{3}|\bfbtrace|\b[a-z]+_[a-z]+\b|^[A-Z][A-Z_0-9]+$|^Unknown error/;

function platformOf(value: string | undefined) {
  const id = (value ?? "").toLowerCase() === "twitter" ? "x" : (value ?? "").toLowerCase();
  return id ? { id, name: getPlatformById(id)?.name ?? value ?? id } : null;
}

export function describeFailure(failure: PublishFailure, copy: SourceCopy): FailureReason {
  const platform = platformOf(failure.platform);
  const values = { platform: platform?.name ?? copy("The network") };
  const code = failure.error && /^[A-Z][A-Z_0-9]+$/.test(failure.error) ? failure.error : undefined;
  const message = (failure.message || (code ? "" : failure.error) || "").trim();
  const raw = !message || RAW_PROVIDER_TEXT.test(message);
  const text = /location_id|location page/i.test(message)
    ? copy("{{platform}} doesn't recognize the chosen location. Pick another one or remove it, then try again.", values)
    : raw
      ? reasonForCode(code, values, copy)
      : message;
  return {
    platform: platform?.id ?? null,
    platformName: platform?.name ?? null,
    text,
    detail: message && text !== message && !/^[A-Z_0-9]+$|^Unknown error/.test(message) ? message : null,
  };
}

function reasonForCode(code: string | undefined, values: { platform: string }, copy: SourceCopy): string {
  switch (code) {
    case "CREDENTIALS_ERROR": {
      return copy("{{platform}} no longer accepts this connection. Reconnect the account, then try again.", values);
    }
    case "RATE_LIMIT_ERROR": {
      return copy("{{platform}} is limiting how much this account can post. Wait a while, then try again.", values);
    }
    case "PREPARATION_ERROR": {
      return copy("The media could not be prepared for {{platform}}. Try again, or use another file.", values);
    }
    case "INVALID_CONTENT": {
      return copy("{{platform}} can't publish this content. Edit the post, then try again.", values);
    }
    case "PUBLISH_REJECTED": {
      return copy("{{platform}} rejected this post. Edit it, then try again.", values);
    }
    default: {
      return copy("{{platform}} could not publish this post. Try again in a few minutes.", values);
    }
  }
}

/** Every reason a post failed. Older posts only have one message for all accounts. */
export function failureReasons(
  post: { errorMessage?: string | null; errorDetails?: Record<string, unknown> | null },
  copy: SourceCopy,
): FailureReason[] {
  const failures = Array.isArray(post.errorDetails?.failedPlatforms)
    ? (post.errorDetails.failedPlatforms as PublishFailure[])
    : [];
  if (failures.length > 0) return failures.map((failure) => describeFailure(failure, copy));
  return post.errorMessage ? [describeFailure({ message: post.errorMessage }, copy)] : [];
}
