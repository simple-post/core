import { hasMediaSource, validateMediaSizes } from "../validation-utils";

import type { Content } from "../../types/post";
import type { PlatformValidationRules, ValidationResult } from "../../types/validation";

const sizes = { image: 50 * 1024 * 1024, video: 50 * 1024 * 1024 };
export const MATRIX_VALIDATION_RULES: PlatformValidationRules = {
  text: { maxLength: 12_000, maxCaptionLength: 12_000 },
  media: { maxCount: 1, maxVideos: 1, maxImages: 1, allowsMixed: false },
  image: { maxSizeBytes: sizes.image },
  video: { maxSizeBytes: sizes.video },
  notes: [
    "Public unencrypted rooms only. Send text or one image or video with an optional caption. Homeserver size limits apply.",
  ],
};
export function validateMatrixContent(content: Content): ValidationResult {
  const media = content.media ?? [];
  const errors = validateMediaSizes("matrix", "Matrix", media, sizes);
  const fail = (field: string, code: string, message: string) =>
    errors.push({ platform: "matrix", severity: "error", field, code, message });
  if (media.length === 0 && !content.text?.trim())
    fail("text", "content_required", "Enter a Matrix message or attach a file.");
  if (media.length > 1 || media.some((m) => !hasMediaSource(m)))
    fail("media", "invalid_attachment", "Choose one image or video.");
  if (
    (content.text?.length ?? 0) > 12_000 ||
    new TextEncoder().encode(JSON.stringify(content.text ?? "")).length > 48_000
  )
    fail("text", "text_too_long", "Shorten the message to fit a Matrix event.");
  return { errors, warnings: [], isValid: errors.length === 0 };
}
