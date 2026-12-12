import { hasMediaSource } from "../validation-utils";

import type { Content, PeerTubeOptions } from "../../types/post";
import type { PlatformValidationRules, ValidationIssue, ValidationResult } from "../../types/validation";

export const PEERTUBE_VALIDATION_RULES: PlatformValidationRules = {
  media: { requiresMedia: true, minCount: 1, maxVideos: 1, maxImages: 0, allowsMixed: false },
  text: { maxCaptionLength: 10_000 },
  video: { requiresVideo: true, maxTitleLength: 120, maxDescriptionLength: 10_000 },
  notes: [
    "One video per post. PeerTube generates the cover. Uploads are private unless you choose another visibility.",
  ],
};

export function peerTubeMetadata(content: Content, options?: PeerTubeOptions) {
  const video = content.media?.find((file) => file.type === "video");
  return {
    name: options?.title?.trim() || video?.title?.trim() || "Untitled video",
    description: options?.description?.trim() || video?.description?.trim() || content.text?.trim(),
  };
}

export function validatePeerTubeContent(content: Content, options?: PeerTubeOptions): ValidationResult {
  const errors: ValidationIssue[] = [];
  const settings = options as Record<string, unknown> | undefined;
  if (
    settings?.published === false ||
    settings?.publishMode === "draft" ||
    settings?.publishAt ||
    settings?.privacyLevel ||
    settings?.visibility ||
    settings?.channelId !== undefined ||
    settings?.channelName !== undefined ||
    settings?.instanceUrl !== undefined ||
    settings?.status ||
    settings?.privacy !== undefined ||
    settings?.thumbnailUrl ||
    settings?.allowComment !== undefined
  ) {
    errors.push({
      platform: "peertube",
      severity: "error",
      field: "privacyStatus",
      code: "unsupported_delivery_options",
      message: "Choose PeerTube visibility with privacyStatus. Use SimplePost to save a draft or schedule delivery.",
    });
  }
  const media = content.media ?? [];
  const video = media[0];
  if (media.length !== 1 || video?.type !== "video" || !hasMediaSource(video)) {
    errors.push({
      platform: "peertube",
      severity: "error",
      field: "media",
      code: "video_required",
      message: "Attach exactly one video to publish on PeerTube.",
    });
  } else if (video.thumbnailPath && !video.thumbnailUrl) {
    // The scheduler automatically supplies a preview URL, sometimes also
    // resolved to a local path. Only an explicit local cover is custom input.
    errors.push({
      platform: "peertube",
      severity: "error",
      field: "media",
      code: "thumbnail_unsupported",
      message: "Remove the custom thumbnail before uploading to PeerTube.",
    });
  }
  if (options?.privacyStatus !== undefined && !["private", "public", "unlisted"].includes(options.privacyStatus)) {
    errors.push({
      platform: "peertube",
      severity: "error",
      field: "privacyStatus",
      code: "invalid_privacy",
      message: "Choose private, unlisted or public visibility for PeerTube.",
    });
  }
  const { name, description } = peerTubeMetadata(content, options);
  for (const [field, text, limit] of [
    ["title", name, 120],
    ["description", description, 10_000],
  ] as const) {
    if (text && (text.length < 3 || text.length > limit))
      errors.push({
        platform: "peertube",
        field,
        code: "invalid_length",
        severity: "error",
        message: `PeerTube ${field} must have 3 to ${limit} characters.`,
        limit,
        actual: text.length,
      });
  }
  return { errors, warnings: [], isValid: errors.length === 0 };
}
