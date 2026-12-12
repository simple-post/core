import { permanentLink } from "../../utils/permanent-media-link";

import type { Content } from "../../types/post";
import type { PlatformValidationRules, ValidationResult } from "../../types/validation";

export const FARCASTER_VALIDATION_RULES: PlatformValidationRules = {
  text: { maxLength: 10_000, maxCaptionLength: 10_000 },
  media: { maxCount: 4, maxVideos: 4, maxImages: 4, allowsMixed: true },
  notes: [
    "Public casts use up to 10,000 UTF-8 bytes. Farcaster embeds up to four permanent HTTPS links. Each URL must fit 256 bytes.",
  ],
};

export const byteLength = (text: string) => new TextEncoder().encode(text).length;

export function durableEmbed(value: string | undefined) {
  if (!value || !/^https:\/\//iu.test(value) || /\s/u.test(value) || byteLength(value) > 256 || !URL.canParse(value))
    return false;
  const url = new URL(value);
  return (
    !url.username &&
    !url.password &&
    ![...url.searchParams.keys()].some((k) =>
      /^(?:x-amz-.+|x-goog-.+|signature|sig|expires|token|access_token|key-pair-id)$/iu.test(k),
    )
  );
}
export function validateFarcasterContent(content: Content): ValidationResult {
  const media = content.media ?? [];
  const errors: ValidationResult["errors"] = [];
  const fail = (field: string, code: string, message: string) =>
    errors.push({ platform: "farcaster", severity: "error", field, code, message });
  if (!content.text?.trim() && media.length === 0) fail("text", "content_required", "Enter a cast or attach media.");
  if (byteLength(content.text ?? "") > 10_000) fail("text", "text_too_long", "Shorten the cast to 10,000 UTF-8 bytes.");
  if (media.length > 4 || media.some((item) => !durableEmbed(permanentLink(item))))
    fail(
      "media",
      "invalid_attachment",
      "Choose up to four permanent HTTPS media URLs of at most 256 bytes each. Farcaster stores these URLs publicly.",
    );
  return { errors, warnings: [], isValid: errors.length === 0 };
}
