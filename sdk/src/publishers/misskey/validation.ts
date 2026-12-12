import { hasMediaSource, validateMediaSizes } from "../validation-utils";

import type { Content, MisskeyOptions } from "../../types/post";
import type { PlatformValidationRules, ValidationResult } from "../../types/validation";

const sizes = { image: 16 * 1024 * 1024, video: 100 * 1024 * 1024 };
export const MISSKEY_VALIDATION_RULES: PlatformValidationRules = {
  text: { maxLength: 3000 },
  media: { maxCount: 16, maxImages: 16, maxVideos: 16, allowsMixed: true },
  image: { maxSizeBytes: sizes.image },
  video: { maxSizeBytes: sizes.video },
  notes: [
    "Misskey notes default to public. Choose home or followers to limit distribution.",
    "Attach up to 16 files. Content warnings have a separate 100 character limit. Individual servers can set stricter limits.",
  ],
};

export function validateMisskeyContent(content: Content, options?: MisskeyOptions, renote = false): ValidationResult {
  const media = content.media ?? [];
  const errors = validateMediaSizes("misskey", "Misskey", media, sizes);
  const add = (code: string, field: string, message: string, actual?: number, limit?: number) =>
    errors.push({ platform: "misskey", severity: "error", code, field, message, actual, limit });
  const settings = options as Record<string, unknown> | undefined;
  if (
    settings?.published === false ||
    settings?.publishMode === "draft" ||
    settings?.publishAt ||
    settings?.privacyStatus ||
    settings?.privacyLevel ||
    settings?.status ||
    settings?.visibleUserIds
  )
    add(
      "delivery_unsupported",
      "accountOptions",
      "Choose a Misskey audience. Use a SimplePost draft or schedule to defer publication.",
    );
  if (!renote && !content.text?.trim() && media.length === 0)
    add("content_required", "text", "Misskey requires text or an attachment.");
  if (
    options?.replyToId !== undefined &&
    (typeof options.replyToId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/u.test(options.replyToId))
  )
    add("invalid_reply_target", "replyToId", "Use a note ID from the connected Misskey server.");
  if (options?.visibility !== undefined && !["public", "home", "followers"].includes(options.visibility))
    add("visibility_invalid", "visibility", "Choose public, home or followers for Misskey.");
  for (const key of ["localOnly", "sensitive"] as const) {
    if (options?.[key] !== undefined && typeof options[key] !== "boolean")
      add("invalid_option", key, "Misskey audience and attachment switches must be booleans.");
  }
  if (
    options?.spoilerText !== undefined &&
    (typeof options.spoilerText !== "string" || [...options.spoilerText].length > 100)
  )
    add("content_warning_invalid", "spoilerText", "Misskey content warnings cannot exceed 100 characters.");
  const length = [...(content.text ?? "")].length;
  if (length > 3000) add("text_too_long", "text", "Misskey notes cannot exceed 3,000 characters.", length, 3000);
  if (media.some((item) => !hasMediaSource(item)))
    add("media_source_missing", "media", "Each attachment needs a path or URL.");
  if (media.length > 16) add("too_many_media", "media", "Misskey allows up to 16 attachments.", media.length, 16);
  if (media.some((m) => [...((m.type === "image" ? m.caption : m.description) ?? "")].length > 512))
    add("media_description_too_long", "media", "Misskey file descriptions cannot exceed 512 characters.");
  return { isValid: errors.length === 0, errors, warnings: [] };
}
