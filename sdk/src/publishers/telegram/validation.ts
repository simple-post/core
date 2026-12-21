import { describeDisplayMessage } from "../../validation/display-message";
import { hasMediaSource, validateMediaSizes, validateUnsupportedDocuments } from "../validation-utils";

import type { Content } from "../../types/post";
import type { PlatformValidationRules, ValidationIssue, ValidationResult } from "../../types/validation";

export const TELEGRAM_MAX_TEXT_LENGTH = 4096;
export const TELEGRAM_MAX_CAPTION_LENGTH = 1024;
export const TELEGRAM_MAX_MEDIA_COUNT = 10;
export const TELEGRAM_MAX_UPLOAD_PHOTO_SIZE_BYTES = 10 * 1024 * 1024;
export const TELEGRAM_MAX_UPLOAD_VIDEO_SIZE_BYTES = 50 * 1024 * 1024;

export const TELEGRAM_VALIDATION_RULES: PlatformValidationRules = {
  text: { maxLength: TELEGRAM_MAX_TEXT_LENGTH, maxCaptionLength: TELEGRAM_MAX_CAPTION_LENGTH },
  media: { maxCount: TELEGRAM_MAX_MEDIA_COUNT, allowsMixed: true },
  image: { maxSizeBytes: TELEGRAM_MAX_UPLOAD_PHOTO_SIZE_BYTES },
  video: { maxSizeBytes: TELEGRAM_MAX_UPLOAD_VIDEO_SIZE_BYTES },
  notes: ["SimplePost downloads URL media and uploads it to Telegram using multipart/form-data."],
};

export function validateTelegramContent(content: Content): ValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const text = content.text ?? "";
  const media = content.media ?? [];
  const mediaCount = media.length;
  errors.push(...validateUnsupportedDocuments("telegram", "Telegram", media));

  if (!text.trim() && mediaCount === 0) {
    errors.push(
      describeDisplayMessage(
        {
          platform: "telegram",
          severity: "error",
          code: "content_required",
          message: "Telegram posts require text or media.",
          field: "text",
        },
        "Telegram posts require text or media.",
      ),
    );
  }

  if (mediaCount > 0) {
    if (text.length > TELEGRAM_MAX_CAPTION_LENGTH) {
      errors.push(
        describeDisplayMessage(
          {
            platform: "telegram",
            severity: "error",
            code: "caption_too_long",
            message: `Telegram media captions cannot exceed ${TELEGRAM_MAX_CAPTION_LENGTH} characters.`,
            field: "text",
            limit: TELEGRAM_MAX_CAPTION_LENGTH,
            actual: text.length,
          },
          "Telegram media captions cannot exceed {{TELEGRAM_MAX_CAPTION_LENGTH}} characters.",
          { TELEGRAM_MAX_CAPTION_LENGTH: String(TELEGRAM_MAX_CAPTION_LENGTH) },
        ),
      );
    }
  } else if (text.length > TELEGRAM_MAX_TEXT_LENGTH) {
    errors.push(
      describeDisplayMessage(
        {
          platform: "telegram",
          severity: "error",
          code: "text_too_long",
          message: `Telegram messages cannot exceed ${TELEGRAM_MAX_TEXT_LENGTH} characters.`,
          field: "text",
          limit: TELEGRAM_MAX_TEXT_LENGTH,
          actual: text.length,
        },
        "Telegram messages cannot exceed {{TELEGRAM_MAX_TEXT_LENGTH}} characters.",
        { TELEGRAM_MAX_TEXT_LENGTH: String(TELEGRAM_MAX_TEXT_LENGTH) },
      ),
    );
  }

  for (const item of media) {
    if (!hasMediaSource(item)) {
      errors.push(
        describeDisplayMessage(
          {
            platform: "telegram",
            severity: "error",
            code: "media_source_missing",
            message: "Media must have either a path or url.",
            field: "media",
          },
          "Media must have either a path or url.",
        ),
      );
      break;
    }
  }

  if (mediaCount > TELEGRAM_MAX_MEDIA_COUNT) {
    errors.push(
      describeDisplayMessage(
        {
          platform: "telegram",
          severity: "error",
          code: "too_many_media",
          message: `Telegram albums cannot contain more than ${TELEGRAM_MAX_MEDIA_COUNT} media items.`,
          field: "media",
          limit: TELEGRAM_MAX_MEDIA_COUNT,
          actual: mediaCount,
        },
        "Telegram albums cannot contain more than {{TELEGRAM_MAX_MEDIA_COUNT}} media items.",
        { TELEGRAM_MAX_MEDIA_COUNT: String(TELEGRAM_MAX_MEDIA_COUNT) },
      ),
    );
  }

  errors.push(
    ...validateMediaSizes("telegram", "Telegram", media, {
      image: TELEGRAM_MAX_UPLOAD_PHOTO_SIZE_BYTES,
      video: TELEGRAM_MAX_UPLOAD_VIDEO_SIZE_BYTES,
    }),
  );

  return { errors, warnings, isValid: errors.length === 0 };
}
