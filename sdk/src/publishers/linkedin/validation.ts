import { describeDisplayMessage } from "../../validation/display-message";
import { countMedia, hasMediaSource, validateMediaSizes } from "../validation-utils";

import type { Content } from "../../types/post";
import type { PlatformValidationRules, ValidationIssue, ValidationResult } from "../../types/validation";

export const LINKEDIN_MAX_TEXT_LENGTH = 3000;
export const LINKEDIN_MAX_IMAGES = 9;
export const LINKEDIN_MAX_VIDEOS = 1;
export const LINKEDIN_MAX_DOCUMENTS = 1;
export const LINKEDIN_MAX_SINGLE_UPLOAD_VIDEO_SIZE_BYTES = 200 * 1024 * 1024;
export const LINKEDIN_MAX_DOCUMENT_SIZE_BYTES = 100 * 1024 * 1024;
export const LINKEDIN_MAX_DOCUMENT_PAGES = 300;

export const LINKEDIN_VALIDATION_RULES: PlatformValidationRules = {
  text: { maxLength: LINKEDIN_MAX_TEXT_LENGTH },
  media: {
    maxCount: LINKEDIN_MAX_IMAGES,
    maxImages: LINKEDIN_MAX_IMAGES,
    maxVideos: LINKEDIN_MAX_VIDEOS,
    maxDocuments: LINKEDIN_MAX_DOCUMENTS,
    allowsMixed: false,
  },
  video: { maxSizeBytes: LINKEDIN_MAX_SINGLE_UPLOAD_VIDEO_SIZE_BYTES },
  document: {
    maxSizeBytes: LINKEDIN_MAX_DOCUMENT_SIZE_BYTES,
    maxPages: LINKEDIN_MAX_DOCUMENT_PAGES,
    supportedFormats: ["application/pdf"],
  },
  notes: [
    "LinkedIn allows larger multipart video uploads, but this publisher currently uses the single-request Assets API upload.",
    "LinkedIn documents (PDF carousels) support a single PDF up to 100 MB and 300 pages per post.",
    "LinkedIn documents an image pixel-count limit, but not a maximum image byte size.",
  ],
};

export function validateLinkedInContent(content: Content): ValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const text = content.text ?? "";
  const media = content.media ?? [];
  const mediaCount = media.length;
  const { images, videos, documents } = countMedia(media);

  if (!text.trim() && mediaCount === 0) {
    errors.push(
      describeDisplayMessage(
        {
          platform: "linkedin",
          severity: "error",
          code: "content_required",
          message: "LinkedIn posts require text or media.",
          field: "text",
        },
        "LinkedIn posts require text or media.",
      ),
    );
  }

  if (text.length > LINKEDIN_MAX_TEXT_LENGTH) {
    errors.push(
      describeDisplayMessage(
        {
          platform: "linkedin",
          severity: "error",
          code: "text_too_long",
          message: `LinkedIn text cannot exceed ${LINKEDIN_MAX_TEXT_LENGTH} characters.`,
          field: "text",
          limit: LINKEDIN_MAX_TEXT_LENGTH,
          actual: text.length,
        },
        "LinkedIn text cannot exceed {{LINKEDIN_MAX_TEXT_LENGTH}} characters.",
        { LINKEDIN_MAX_TEXT_LENGTH: String(LINKEDIN_MAX_TEXT_LENGTH) },
      ),
    );
  }

  for (const item of media) {
    if (!hasMediaSource(item)) {
      errors.push(
        describeDisplayMessage(
          {
            platform: "linkedin",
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

  if (documents > 0 && (images > 0 || videos > 0)) {
    errors.push(
      describeDisplayMessage(
        {
          platform: "linkedin",
          severity: "error",
          code: "mixed_media_not_supported",
          message: "LinkedIn posts cannot mix PDF documents with images or videos.",
          field: "media",
        },
        "LinkedIn posts cannot mix PDF documents with images or videos.",
      ),
    );
  } else if (videos > 0 && images > 0) {
    errors.push(
      describeDisplayMessage(
        {
          platform: "linkedin",
          severity: "error",
          code: "mixed_media_not_supported",
          message: "LinkedIn posts cannot mix images and videos.",
          field: "media",
        },
        "LinkedIn posts cannot mix images and videos.",
      ),
    );
  }

  if (documents > LINKEDIN_MAX_DOCUMENTS) {
    errors.push(
      describeDisplayMessage(
        {
          platform: "linkedin",
          severity: "error",
          code: "too_many_documents",
          message: "LinkedIn supports only one PDF document per post.",
          field: "media",
          limit: LINKEDIN_MAX_DOCUMENTS,
          actual: documents,
        },
        "LinkedIn supports only one PDF document per post.",
      ),
    );
  }

  if (videos > LINKEDIN_MAX_VIDEOS) {
    errors.push(
      describeDisplayMessage(
        {
          platform: "linkedin",
          severity: "error",
          code: "too_many_videos",
          message: "LinkedIn supports only one video per post.",
          field: "media",
          limit: LINKEDIN_MAX_VIDEOS,
          actual: videos,
        },
        "LinkedIn supports only one video per post.",
      ),
    );
  }

  if (images > LINKEDIN_MAX_IMAGES) {
    warnings.push(
      describeDisplayMessage(
        {
          platform: "linkedin",
          severity: "warning",
          code: "too_many_images",
          message: `LinkedIn supports up to ${LINKEDIN_MAX_IMAGES} images. Only the first ${LINKEDIN_MAX_IMAGES} will be posted.`,
          field: "media",
          limit: LINKEDIN_MAX_IMAGES,
          actual: images,
        },
        "LinkedIn supports up to {{LINKEDIN_MAX_IMAGES}} images. Only the first {{LINKEDIN_MAX_IMAGES2}} will be posted.",
        { LINKEDIN_MAX_IMAGES: String(LINKEDIN_MAX_IMAGES), LINKEDIN_MAX_IMAGES2: String(LINKEDIN_MAX_IMAGES) },
      ),
    );
  }

  errors.push(
    ...validateMediaSizes("linkedin", "LinkedIn", media, {
      video: LINKEDIN_MAX_SINGLE_UPLOAD_VIDEO_SIZE_BYTES,
      document: LINKEDIN_MAX_DOCUMENT_SIZE_BYTES,
    }),
  );

  return { errors, warnings, isValid: errors.length === 0 };
}
