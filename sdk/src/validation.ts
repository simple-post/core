import { BLUESKY_VALIDATION_RULES, validateBlueskyContent } from "./publishers/bluesky/validation";
import { FACEBOOK_VALIDATION_RULES, validateFacebookContent } from "./publishers/facebook/validation";
import { FOREM_VALIDATION_RULES, validateForemContent } from "./publishers/forem/validation";
import { validateInstagramPublishingOptions } from "./publishers/instagram/publishing-options";
import { INSTAGRAM_VALIDATION_RULES, validateInstagramContent } from "./publishers/instagram/validation";
import { LINKEDIN_VALIDATION_RULES, validateLinkedInContent } from "./publishers/linkedin/validation";
import { PINTEREST_VALIDATION_RULES, validatePinterestContent } from "./publishers/pinterest/validation";
import { TELEGRAM_VALIDATION_RULES, validateTelegramContent } from "./publishers/telegram/validation";
import { THREADS_VALIDATION_RULES, validateThreadsContent } from "./publishers/threads/validation";
import { TIKTOK_VALIDATION_RULES, validateTikTokContent } from "./publishers/tiktok/validation";
import { X_VALIDATION_RULES, validateXContent } from "./publishers/x/validation";
import { YOUTUBE_VALIDATION_RULES, validateYouTubeContent } from "./publishers/youtube/validation";
import { attributionError } from "./validation/attribution";
import {
  describeDisplayMessage,
  displayMessage,
  getDisplayMessage,
  withDisplayMessage,
} from "./validation/display-message";
import { validateFinalOptions } from "./validation/final-options";
import { validateStoryPlacement } from "./validation/story-placement";

import type { Content, Platform, PostOptions } from "./types/post";
import type { PlatformValidationRules, ValidationResult } from "./types/validation";

export { MAX_THREAD_SEGMENTS } from "./types/api";

interface PlatformValidator {
  rules: PlatformValidationRules;
  validate: (content: Content) => ValidationResult;
}

export const PLATFORM_VALIDATORS: Record<Platform, PlatformValidator> = {
  x: { rules: X_VALIDATION_RULES, validate: validateXContent },
  youtube: { rules: YOUTUBE_VALIDATION_RULES, validate: validateYouTubeContent },
  telegram: { rules: TELEGRAM_VALIDATION_RULES, validate: validateTelegramContent },
  facebook: { rules: FACEBOOK_VALIDATION_RULES, validate: validateFacebookContent },
  instagram: { rules: INSTAGRAM_VALIDATION_RULES, validate: validateInstagramContent },
  tiktok: { rules: TIKTOK_VALIDATION_RULES, validate: validateTikTokContent },
  bluesky: { rules: BLUESKY_VALIDATION_RULES, validate: validateBlueskyContent },
  threads: { rules: THREADS_VALIDATION_RULES, validate: validateThreadsContent },
  linkedin: { rules: LINKEDIN_VALIDATION_RULES, validate: validateLinkedInContent },
  pinterest: { rules: PINTEREST_VALIDATION_RULES, validate: validatePinterestContent },
  forem: { rules: FOREM_VALIDATION_RULES, validate: validateForemContent },
};

export function getValidationRulesForPlatform(platform: Platform): PlatformValidationRules {
  return PLATFORM_VALIDATORS[platform]?.rules ?? {};
}

export function validateContentForPlatform(
  platform: Platform,
  content: Content,
  options?: PostOptions,
): ValidationResult {
  const placement = (options?.[platform] as { placement?: unknown } | undefined)?.placement;
  if (platform === "instagram" && options?.instagram?.paidPartnership) {
    const credentials = options.instagram.credentials;
    const photo = content.media?.length === 1 && content.media[0]?.type === "image";
    // Meta documents the label for feed media only. With placement "both"
    // the feed post or Reel carries it and the Story is published without it.
    let message: ReturnType<typeof displayMessage> | undefined;
    if (credentials && credentials.graphApi !== "facebook") {
      message = displayMessage("Paid Partnership publishing requires Instagram connected through a Facebook Page.");
    } else if (placement === "story") {
      message = photo
        ? displayMessage(
            "Instagram can’t apply the Paid Partnership label to a Story. Choose Feed only or Feed and Story.",
          )
        : displayMessage(
            "Instagram can’t apply the Paid Partnership label to a Story. Choose Reel only or Reel and Story.",
          );
    }
    if (message) {
      return {
        isValid: false,
        errors: [
          withDisplayMessage(
            {
              platform,
              severity: "error",
              code: "instagram_paid_partnership_unavailable",
              field: "accountOptions.paidPartnership",
            },
            message,
          ),
        ],
        warnings: [],
      };
    }
  }
  const story = validateStoryPlacement(platform, content, placement, options?.facebook?.publishAt);
  const message = attributionError(platform, content, options);
  if (message) {
    story.errors.push({ platform, severity: "error", field: "options", code: "invalid_attribution", message });
    story.isValid = false;
  }
  const publishing =
    platform === "instagram" ? validateInstagramPublishingOptions(content, options?.instagram) : undefined;
  if (placement === "story" && (platform === "instagram" || platform === "facebook")) {
    return {
      errors: [...story.errors, ...(publishing?.errors ?? [])],
      warnings: [...story.warnings, ...(publishing?.warnings ?? [])],
      isValid: story.errors.length === 0 && (publishing?.errors.length ?? 0) === 0,
    };
  }

  let result: ValidationResult;
  switch (platform) {
    case "threads": {
      result = validateThreadsContent(content, options?.threads);
      break;
    }
    case "tiktok": {
      result = validateTikTokContent(content, options?.tiktok);
      break;
    }
    case "youtube": {
      result = validateYouTubeContent(content, options?.youtube);
      break;
    }
    case "pinterest": {
      result = validatePinterestContent(content, options?.pinterest);
      break;
    }
    default: {
      result = PLATFORM_VALIDATORS[platform].validate(content);
    }
  }
  // Silent attachment loss is never a successful validation.
  const destructive = new Set([
    "too_many_images",
    "too_many_videos",
    "too_many_media",
    "images_ignored",
    "title_truncated",
  ]);
  result.errors.push(
    ...result.warnings
      .filter((issue) => destructive.has(issue.code))
      .map((issue) => {
        const result = {
          ...issue,
          severity: "error" as const,
          message: `${issue.message.split(". Only")[0].split(". The title")[0]}. Remove extra attachments before publishing.`,
        };
        const descriptor = getDisplayMessage(issue);
        return descriptor
          ? describeDisplayMessage(
              result,
              `${descriptor.source.split(". Only")[0].split(". The title")[0]}. Remove extra attachments before publishing.`,
              descriptor.values,
            )
          : result;
      }),
  );
  result.warnings = result.warnings.filter((issue) => !destructive.has(issue.code));
  const extra = validateFinalOptions(platform, content, options);
  if (platform === "telegram")
    result.errors = result.errors.filter((issue) => !["text_too_long", "caption_too_long"].includes(issue.code));
  result.errors.push(...story.errors);
  result.warnings.push(...story.warnings);
  result.errors.push(...extra.filter((issue) => issue.severity === "error"));
  result.warnings.push(...extra.filter((issue) => issue.severity === "warning"));
  result.errors.push(...(publishing?.errors ?? []));
  result.warnings.push(...(publishing?.warnings ?? []));
  result.isValid = result.errors.length === 0;
  return result;
}

export { BLUESKY_VALIDATION_RULES, validateBlueskyContent } from "./publishers/bluesky/validation";
export { FACEBOOK_VALIDATION_RULES, validateFacebookContent } from "./publishers/facebook/validation";
export { FOREM_VALIDATION_RULES, validateForemContent } from "./publishers/forem/validation";
export { INSTAGRAM_VALIDATION_RULES, validateInstagramContent } from "./publishers/instagram/validation";
export { LINKEDIN_VALIDATION_RULES, validateLinkedInContent } from "./publishers/linkedin/validation";
export { PINTEREST_VALIDATION_RULES, validatePinterestContent } from "./publishers/pinterest/validation";
export { TELEGRAM_VALIDATION_RULES, validateTelegramContent } from "./publishers/telegram/validation";
export {
  THREADS_REPLY_ID_PATTERN,
  THREADS_VALIDATION_RULES,
  validateThreadsContent,
} from "./publishers/threads/validation";
export { TIKTOK_VALIDATION_RULES, validateTikTokContent } from "./publishers/tiktok/validation";
export { X_VALIDATION_RULES, validateXContent, getXTextLength } from "./publishers/x/validation";
export { YOUTUBE_VALIDATION_RULES, validateYouTubeContent } from "./publishers/youtube/validation";

export {
  describeDisplayMessage,
  displayMessage,
  getDisplayMessage,
  copyDisplayMessage,
  canonicalDisplayMessage,
  withDisplayMessage,
} from "./validation/display-message";
export type { DisplayMessage, DisplayValues } from "./validation/display-message";
