import { hasMediaSource, validateMediaSizes } from "../validation-utils";

import type { Content, MastodonOptions } from "../../types/post";
import type { PlatformValidationRules, ValidationIssue, ValidationResult } from "../../types/validation";

const sizes = { image: 16 * 1024 * 1024, video: 99 * 1024 * 1024 };
export const MASTODON_VALIDATION_RULES: PlatformValidationRules = {
  text: { maxLength: 500 },
  media: { maxCount: 4, maxImages: 4, maxVideos: 1, allowsMixed: false },
  image: { maxSizeBytes: sizes.image },
  video: { maxSizeBytes: sizes.video },
  notes: [
    "Mastodon counts links as 23 characters and includes content warnings. Individual servers may set stricter limits.",
    "Attach up to four images or one video. The account’s default visibility applies unless overridden.",
  ],
};

export function mastodonLength(text: string, reserved = 23): number {
  const normalized = text
    .replaceAll(/https?:\/\/[^\s]+/giu, "x".repeat(reserved))
    .replaceAll(/(^|\s)(@\w+)@[\w.-]+/gu, "$1$2");
  return [...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(normalized)].length;
}

export function validateMastodonContent(content: Content, options?: MastodonOptions): ValidationResult {
  const media = content.media ?? [];
  const errors = validateMediaSizes("mastodon", "Mastodon", media, sizes);
  const add = (code: string, field: string, message: string, actual?: number, limit?: number) =>
    errors.push({
      platform: "mastodon",
      severity: "error",
      code,
      field,
      message,
      actual,
      limit,
    } satisfies ValidationIssue);
  const settings = options as Record<string, unknown> | undefined;
  if (
    settings?.published === false ||
    settings?.publishMode === "draft" ||
    settings?.publishAt ||
    settings?.privacyStatus ||
    settings?.privacyLevel ||
    settings?.status
  ) {
    add(
      "delivery_unsupported",
      "accountOptions",
      "Set Mastodon visibility explicitly. Use a SimplePost draft or schedule to defer publication.",
    );
  }
  if (!content.text?.trim() && media.length === 0) add("content_required", "text", "Mastodon requires text or media.");
  if (
    options?.replyToId !== undefined &&
    (typeof options.replyToId !== "string" || !/^\d{1,32}$/u.test(options.replyToId))
  )
    add("invalid_reply_target", "replyToId", "Use a Mastodon status ID from your own server.");
  if (options?.visibility !== undefined && !["public", "unlisted", "private"].includes(options.visibility))
    add("visibility_invalid", "visibility", "Choose public, unlisted or followers only for Mastodon.");
  if (options?.spoilerText !== undefined && typeof options.spoilerText !== "string")
    add("content_warning_invalid", "spoilerText", "Mastodon content warnings must be text.");
  const length = mastodonLength(content.text ?? "") + mastodonLength(String(options?.spoilerText ?? ""));
  if (length > 500)
    add(
      "text_too_long",
      "text",
      "Mastodon posts including the content warning cannot exceed 500 characters.",
      length,
      500,
    );
  if (media.some((item) => !hasMediaSource(item)))
    add("media_source_missing", "media", "Media must have either a path or url.");
  if (media.length > 4) add("too_many_media", "media", "Mastodon allows up to four attachments.", media.length, 4);
  if (media.length > 1 && media.some((item) => item.type === "video" || item.contentType === "image/gif"))
    add("mixed_media_not_supported", "media", "Mastodon requires a video or animated GIF to be the only attachment.");
  return { isValid: errors.length === 0, errors, warnings: [] };
}
