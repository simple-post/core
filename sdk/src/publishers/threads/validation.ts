import twitterText from "twitter-text";

import { describeDisplayMessage, withDisplayMessage, displayMessage } from "../../validation/display-message";
import { hasMediaSource, validateMediaSizes, validateUnsupportedDocuments } from "../validation-utils";

import type { Content, PostOptions } from "../../types/post";
import type { PlatformValidationRules, ValidationIssue, ValidationResult } from "../../types/validation";

export const THREADS_MAX_TEXT_LENGTH = 500;
export const THREADS_MAX_UNIQUE_LINKS = 5;
export const THREADS_MAX_MEDIA_COUNT = 20;
export const THREADS_MAX_VIDEOS = 20;
export const THREADS_MAX_IMAGE_SIZE_BYTES = 8 * 1024 * 1024;
export const THREADS_MAX_VIDEO_SIZE_BYTES = 1024 * 1024 * 1024;

export const THREADS_VALIDATION_RULES: PlatformValidationRules = {
  text: { maxLength: THREADS_MAX_TEXT_LENGTH, maxUniqueLinks: THREADS_MAX_UNIQUE_LINKS },
  media: {
    maxCount: THREADS_MAX_MEDIA_COUNT,
    maxImages: THREADS_MAX_MEDIA_COUNT,
    maxVideos: THREADS_MAX_VIDEOS,
    allowsMixed: true,
  },
  image: { maxSizeBytes: THREADS_MAX_IMAGE_SIZE_BYTES },
  video: { maxSizeBytes: THREADS_MAX_VIDEO_SIZE_BYTES },
};

export const THREADS_REPLY_ID_PATTERN = /^[1-9]\d{0,39}$/u;

function countUniqueLinks(text: string): number {
  const links = new Set<string>();
  const add = (link: string) => {
    try {
      // Normalize host casing and implicit root paths while preserving distinct paths and queries.
      const url = new URL(link);
      if (url.hostname.includes(".")) links.add(url.href);
    } catch {
      // Malformed links are not valid destinations.
    }
  };
  // Explicit URLs can use suffixes outside twitter-text's domain list. Consume the full
  // URL first so a destination embedded in its query never becomes another link.
  const remaining = text.replaceAll(/\bhttps?:\/\/[^\s<>"'`“”]+/gi, (link) => {
    add(link.replace(/[.,!?;:)\]}]+$/u, ""));
    return " ";
  });
  for (const link of twitterText.extractUrls(remaining)) add(`https://${link}`);
  return links.size;
}

export function validateThreadsReplyTarget(id: unknown): ValidationIssue | undefined {
  if (id === undefined || (typeof id === "string" && THREADS_REPLY_ID_PATTERN.test(id))) return;
  return withDisplayMessage(
    { platform: "threads", severity: "error", code: "reply_target_invalid", field: "accountOptions.replyToId" },
    displayMessage("Use a positive numeric Threads media ID as the reply target."),
  );
}

export function validateThreadsContent(content: Content, options?: PostOptions["threads"]): ValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const text = content.text ?? "";
  const media = content.media ?? [];
  const mediaCount = media.length;
  errors.push(...validateUnsupportedDocuments("threads", "Threads", media));

  const invalidTarget = validateThreadsReplyTarget(options?.replyToId);
  if (invalidTarget) errors.push(invalidTarget);

  let videos = 0;
  for (const item of media) {
    if (item.type === "video") videos += 1;
  }

  if (!text.trim() && mediaCount === 0) {
    errors.push(
      describeDisplayMessage(
        {
          platform: "threads",
          severity: "error",
          code: "content_required",
          message: "Threads posts require text or media.",
          field: "text",
        },
        "Threads posts require text or media.",
      ),
    );
  }

  if (text.length > THREADS_MAX_TEXT_LENGTH) {
    errors.push(
      describeDisplayMessage(
        {
          platform: "threads",
          severity: "error",
          code: "text_too_long",
          message: `Threads text cannot exceed ${THREADS_MAX_TEXT_LENGTH} characters.`,
          field: "text",
          limit: THREADS_MAX_TEXT_LENGTH,
          actual: text.length,
        },
        "Threads text cannot exceed {{THREADS_MAX_TEXT_LENGTH}} characters.",
        { THREADS_MAX_TEXT_LENGTH: String(THREADS_MAX_TEXT_LENGTH) },
      ),
    );
  }

  const uniqueLinks = countUniqueLinks(text);
  if (uniqueLinks > THREADS_MAX_UNIQUE_LINKS) {
    errors.push(
      withDisplayMessage(
        {
          platform: "threads",
          severity: "error",
          code: "too_many_links",
          field: "text",
          limit: THREADS_MAX_UNIQUE_LINKS,
          actual: uniqueLinks,
        },
        displayMessage(
          "Threads allows up to {{limit}} unique links per post. This post has {{actual}}. Remove links or move them to a reply.",
          { limit: THREADS_MAX_UNIQUE_LINKS, actual: uniqueLinks },
        ),
      ),
    );
  }

  for (const item of media) {
    if (!hasMediaSource(item)) {
      errors.push(
        describeDisplayMessage(
          {
            platform: "threads",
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

  if (videos > THREADS_MAX_VIDEOS) {
    errors.push(
      describeDisplayMessage(
        {
          platform: "threads",
          severity: "error",
          code: "too_many_videos",
          message: `Threads supports up to ${THREADS_MAX_VIDEOS} videos per carousel.`,
          field: "media",
          limit: THREADS_MAX_VIDEOS,
          actual: videos,
        },
        "Threads supports up to {{THREADS_MAX_VIDEOS}} videos per carousel.",
        { THREADS_MAX_VIDEOS: String(THREADS_MAX_VIDEOS) },
      ),
    );
  }

  if (mediaCount > THREADS_MAX_MEDIA_COUNT) {
    errors.push(
      describeDisplayMessage(
        {
          platform: "threads",
          severity: "error",
          code: "too_many_media",
          message: `Threads supports up to ${THREADS_MAX_MEDIA_COUNT} media items per carousel.`,
          field: "media",
          limit: THREADS_MAX_MEDIA_COUNT,
          actual: mediaCount,
        },
        "Threads supports up to {{THREADS_MAX_MEDIA_COUNT}} media items per carousel.",
        { THREADS_MAX_MEDIA_COUNT: String(THREADS_MAX_MEDIA_COUNT) },
      ),
    );
  }

  errors.push(
    ...validateMediaSizes("threads", "Threads", media, {
      image: THREADS_MAX_IMAGE_SIZE_BYTES,
      video: THREADS_MAX_VIDEO_SIZE_BYTES,
    }),
  );

  return { errors, warnings, isValid: errors.length === 0 };
}
