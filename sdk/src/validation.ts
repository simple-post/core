import { BLUESKY_VALIDATION_RULES, validateBlueskyContent } from "./publishers/bluesky/validation";
import { DISCORD_VALIDATION_RULES, validateDiscordContent } from "./publishers/discord/validation";
import { DISCOURSE_VALIDATION_RULES, validateDiscourseContent } from "./publishers/discourse/validation";
import { FACEBOOK_VALIDATION_RULES, validateFacebookContent } from "./publishers/facebook/validation";
import { FARCASTER_VALIDATION_RULES, validateFarcasterContent } from "./publishers/farcaster/validation";
import { FOREM_VALIDATION_RULES, validateForemContent } from "./publishers/forem/validation";
import { GITHUB_VALIDATION_RULES, validateGitHubContent } from "./publishers/github/validation";
import { HIVE_VALIDATION_RULES, validateHiveContent } from "./publishers/hive/validation";
import { INSTAGRAM_VALIDATION_RULES, validateInstagramContent } from "./publishers/instagram/validation";
import { LEMMY_VALIDATION_RULES, validateLemmyContent } from "./publishers/lemmy/validation";
import { LINKEDIN_VALIDATION_RULES, validateLinkedInContent } from "./publishers/linkedin/validation";
import { MASTODON_VALIDATION_RULES, validateMastodonContent } from "./publishers/mastodon/validation";
import { MATRIX_VALIDATION_RULES, validateMatrixContent } from "./publishers/matrix/validation";
import { MISSKEY_VALIDATION_RULES, validateMisskeyContent } from "./publishers/misskey/validation";
import { NOSTR_VALIDATION_RULES, validateNostrContent } from "./publishers/nostr/validation";
import { PEERTUBE_VALIDATION_RULES, validatePeerTubeContent } from "./publishers/peertube/validation";
import { PINTEREST_VALIDATION_RULES, validatePinterestContent } from "./publishers/pinterest/validation";
import { STEEM_VALIDATION_RULES, validateSteemContent } from "./publishers/steem/validation";
import { TELEGRAM_VALIDATION_RULES, validateTelegramContent } from "./publishers/telegram/validation";
import { THREADS_VALIDATION_RULES, validateThreadsContent } from "./publishers/threads/validation";
import { TIKTOK_VALIDATION_RULES, validateTikTokContent } from "./publishers/tiktok/validation";
import { VIMEO_VALIDATION_RULES, validateVimeoContent } from "./publishers/vimeo/validation";
import { WORDPRESS_VALIDATION_RULES, validateWordPressContent } from "./publishers/wordpress/validation";
import { X_VALIDATION_RULES, validateXContent } from "./publishers/x/validation";
import { YOUTUBE_VALIDATION_RULES, validateYouTubeContent } from "./publishers/youtube/validation";
import { describeDisplayMessage, getDisplayMessage } from "./validation/display-message";
import { validateFinalOptions } from "./validation/final-options";
import { validateStoryPlacement } from "./validation/story-placement";

import type { Content, Platform, PostOptions } from "./types/post";
import type { PlatformValidationRules, ValidationResult } from "./types/validation";

export { steemTitle } from "./publishers/steem/validation";
export { hiveTitle } from "./publishers/hive/validation";
export { lemmyTitle } from "./publishers/lemmy/validation";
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
  peertube: { rules: PEERTUBE_VALIDATION_RULES, validate: validatePeerTubeContent },
  steem: { rules: STEEM_VALIDATION_RULES, validate: validateSteemContent },
  vimeo: { rules: VIMEO_VALIDATION_RULES, validate: validateVimeoContent },
  bluesky: { rules: BLUESKY_VALIDATION_RULES, validate: validateBlueskyContent },
  threads: { rules: THREADS_VALIDATION_RULES, validate: validateThreadsContent },
  linkedin: { rules: LINKEDIN_VALIDATION_RULES, validate: validateLinkedInContent },
  pinterest: { rules: PINTEREST_VALIDATION_RULES, validate: validatePinterestContent },
  discord: { rules: DISCORD_VALIDATION_RULES, validate: validateDiscordContent },
  github: { rules: GITHUB_VALIDATION_RULES, validate: validateGitHubContent },
  farcaster: { rules: FARCASTER_VALIDATION_RULES, validate: validateFarcasterContent },
  matrix: { rules: MATRIX_VALIDATION_RULES, validate: validateMatrixContent },
  nostr: { rules: NOSTR_VALIDATION_RULES, validate: validateNostrContent },
  discourse: { rules: DISCOURSE_VALIDATION_RULES, validate: validateDiscourseContent },
  hive: { rules: HIVE_VALIDATION_RULES, validate: validateHiveContent },
  lemmy: { rules: LEMMY_VALIDATION_RULES, validate: validateLemmyContent },
  mastodon: { rules: MASTODON_VALIDATION_RULES, validate: validateMastodonContent },
  misskey: { rules: MISSKEY_VALIDATION_RULES, validate: validateMisskeyContent },
  forem: { rules: FOREM_VALIDATION_RULES, validate: validateForemContent },
  wordpress: { rules: WORDPRESS_VALIDATION_RULES, validate: validateWordPressContent },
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
    let message: string | undefined;
    if (credentials && credentials.graphApi !== "facebook") {
      message = "Paid Partnership publishing requires Instagram connected through a Facebook Page.";
    } else if (placement === "story") {
      // Meta documents the label for feed media only. With placement "both"
      // the Reel carries it and the Story is published without it.
      message = "Instagram can’t apply the Paid Partnership label to a Story. Choose Reel only or Reel and Story.";
    }
    if (message) {
      return {
        isValid: false,
        errors: [
          {
            platform,
            severity: "error",
            code: "instagram_paid_partnership_unavailable",
            message,
            field: "accountOptions.paidPartnership",
          },
        ],
        warnings: [],
      };
    }
  }
  const story = validateStoryPlacement(platform, content, placement, options?.facebook?.publishAt);
  if (placement === "story" && (platform === "instagram" || platform === "facebook")) return story;

  let result: ValidationResult;
  switch (platform) {
    case "github": {
      result = validateGitHubContent(content, options?.github?.title);
      break;
    }
    case "farcaster": {
      result = validateFarcasterContent(content);
      break;
    }
    case "matrix": {
      result = validateMatrixContent(content);
      break;
    }
    case "nostr": {
      result = validateNostrContent(content, options?.nostr);
      break;
    }
    case "lemmy": {
      result = validateLemmyContent(content, options?.lemmy);
      break;
    }
    case "hive": {
      result = validateHiveContent(content, options?.hive);
      break;
    }
    case "discourse": {
      result = validateDiscourseContent(content, options?.discourse?.title);
      break;
    }
    case "tiktok": {
      result = validateTikTokContent(content, options?.tiktok);
      break;
    }
    case "peertube": {
      result = validatePeerTubeContent(content, options?.peertube);
      break;
    }
    case "steem": {
      result = validateSteemContent(content, options?.steem);
      break;
    }
    case "vimeo": {
      result = validateVimeoContent(content, options?.vimeo);
      break;
    }
    case "youtube": {
      result = validateYouTubeContent(content, options?.youtube);
      break;
    }
    case "mastodon": {
      result = validateMastodonContent(content, options?.mastodon);
      break;
    }
    case "misskey": {
      result = validateMisskeyContent(content, options?.misskey);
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
  result.isValid = result.errors.length === 0;
  return result;
}

export { PEERTUBE_VALIDATION_RULES, validatePeerTubeContent } from "./publishers/peertube/validation";
export { STEEM_VALIDATION_RULES, validateSteemContent } from "./publishers/steem/validation";
export { VIMEO_VALIDATION_RULES, validateVimeoContent } from "./publishers/vimeo/validation";
export { BLUESKY_VALIDATION_RULES, validateBlueskyContent } from "./publishers/bluesky/validation";
export { FACEBOOK_VALIDATION_RULES, validateFacebookContent } from "./publishers/facebook/validation";
export { DISCORD_VALIDATION_RULES, validateDiscordContent } from "./publishers/discord/validation";
export { GITHUB_VALIDATION_RULES, validateGitHubContent } from "./publishers/github/validation";
export { FARCASTER_VALIDATION_RULES, validateFarcasterContent } from "./publishers/farcaster/validation";
export { MATRIX_VALIDATION_RULES, validateMatrixContent } from "./publishers/matrix/validation";
export { NOSTR_VALIDATION_RULES, validateNostrContent } from "./publishers/nostr/validation";
export { DISCOURSE_VALIDATION_RULES, validateDiscourseContent } from "./publishers/discourse/validation";
export { HIVE_VALIDATION_RULES, validateHiveContent } from "./publishers/hive/validation";
export { LEMMY_VALIDATION_RULES, validateLemmyContent } from "./publishers/lemmy/validation";
export { MASTODON_VALIDATION_RULES, mastodonLength, validateMastodonContent } from "./publishers/mastodon/validation";
export { MISSKEY_VALIDATION_RULES, validateMisskeyContent } from "./publishers/misskey/validation";
export { FOREM_VALIDATION_RULES, validateForemContent } from "./publishers/forem/validation";
export { WORDPRESS_VALIDATION_RULES, validateWordPressContent } from "./publishers/wordpress/validation";
export { INSTAGRAM_VALIDATION_RULES, validateInstagramContent } from "./publishers/instagram/validation";
export { LINKEDIN_VALIDATION_RULES, validateLinkedInContent } from "./publishers/linkedin/validation";
export { PINTEREST_VALIDATION_RULES, validatePinterestContent } from "./publishers/pinterest/validation";
export { TELEGRAM_VALIDATION_RULES, validateTelegramContent } from "./publishers/telegram/validation";
export { THREADS_VALIDATION_RULES, validateThreadsContent } from "./publishers/threads/validation";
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
