import { hasMediaSource } from "../validation-utils";

import type { Content, VimeoOptions } from "../../types/post";
import type { PlatformValidationRules, ValidationIssue, ValidationResult } from "../../types/validation";

export const VIMEO_VALIDATION_RULES: PlatformValidationRules = {
  media: { requiresMedia: true, minCount: 1, maxVideos: 1, maxImages: 0, allowsMixed: false },
  video: { requiresVideo: true },
  notes: ["One video per post. Vimeo generates the cover. Uploads are private unless you choose another visibility."],
};

export function validateVimeoContent(content: Content, options?: VimeoOptions): ValidationResult {
  const errors: ValidationIssue[] = [];
  const settings = options as Record<string, unknown> | undefined;
  if (
    settings?.published === false ||
    settings?.publishMode === "draft" ||
    settings?.publishAt ||
    settings?.privacyLevel ||
    settings?.visibility ||
    settings?.status
  ) {
    errors.push({
      platform: "vimeo",
      severity: "error",
      field: "privacyStatus",
      code: "unsupported_delivery_options",
      message: "Choose Vimeo visibility with privacyStatus. Use SimplePost to save a draft or schedule delivery.",
    });
  }
  const media = content.media ?? [];
  const video = media[0];
  if (media.length !== 1 || video?.type !== "video" || !hasMediaSource(video)) {
    errors.push({
      platform: "vimeo",
      severity: "error",
      field: "media",
      code: "video_required",
      message: "Attach exactly one video to publish on Vimeo.",
    });
  } else if (video.thumbnailPath && !video.thumbnailUrl) {
    // The scheduler automatically supplies a preview URL, sometimes also
    // resolved to a local path. Only an explicit local cover is custom input.
    errors.push({
      platform: "vimeo",
      severity: "error",
      field: "media",
      code: "thumbnail_unsupported",
      message: "Remove the custom thumbnail before uploading to Vimeo.",
    });
  }
  if (options?.privacyStatus !== undefined && !["private", "public", "unlisted"].includes(options.privacyStatus)) {
    errors.push({
      platform: "vimeo",
      severity: "error",
      field: "privacyStatus",
      code: "invalid_privacy",
      message: "Choose private, unlisted or public visibility for Vimeo.",
    });
  }
  return { errors, warnings: [], isValid: errors.length === 0 };
}
