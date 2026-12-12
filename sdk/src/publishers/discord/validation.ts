import type { Content } from "../../types/post";
import type { PlatformValidationRules, ValidationIssue, ValidationResult } from "../../types/validation";

const MAX_UPLOAD = 10 * 1024 * 1024;
export const DISCORD_VALIDATION_RULES: PlatformValidationRules = {
  text: { maxLength: 2000, maxCaptionLength: 2000 },
  media: { maxCount: 10, allowsMixed: true },
  image: { maxSizeBytes: MAX_UPLOAD },
  video: { maxSizeBytes: MAX_UPLOAD },
};

export function validateDiscordContent(content: Content): ValidationResult {
  const errors: ValidationIssue[] = [];
  const fail = (field: string, code: string, message: string) =>
    errors.push({ platform: "discord", severity: "error", field, code, message });
  const media = content.media ?? [];
  if (!content.text?.trim() && media.length === 0)
    fail("text", "content_required", "Add text or an attachment for Discord.");
  if ((content.text?.length ?? 0) > 2000) fail("text", "text_too_long", "Discord allows 2,000 characters per message.");
  if (media.length > 10) fail("media", "too_many_media", "Discord allows 10 attachments per message.");
  if (media.some((item) => (item.size ?? 0) > MAX_UPLOAD))
    fail("media", "media_too_large", "Use Discord attachments of 10 MiB or less per file.");
  if (media.some((item) => item.type === "image" && (item.caption?.length ?? 0) > 1024))
    fail("media", "caption_too_long", "Discord attachment descriptions allow 1,024 characters.");
  return { errors, warnings: [], isValid: errors.length === 0 };
}
