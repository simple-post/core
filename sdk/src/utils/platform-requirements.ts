import { BlueskyPublisher } from "../publishers/bluesky";
import { DiscordPublisher } from "../publishers/discord";
import { DiscoursePublisher } from "../publishers/discourse";
import { FacebookPublisher } from "../publishers/facebook";
import { FarcasterPublisher } from "../publishers/farcaster";
import { ForemPublisher } from "../publishers/forem";
import { GitHubPublisher } from "../publishers/github";
import { HivePublisher } from "../publishers/hive";
import { InstagramPublisher } from "../publishers/instagram";
import { LemmyPublisher } from "../publishers/lemmy";
import { LinkedInPublisher } from "../publishers/linkedin";
import { MastodonPublisher } from "../publishers/mastodon";
import { MatrixPublisher } from "../publishers/matrix";
import { MisskeyPublisher } from "../publishers/misskey";
import { NostrPublisher } from "../publishers/nostr";
import { PeerTubePublisher } from "../publishers/peertube";
import { PinterestPublisher } from "../publishers/pinterest";
import { SteemPublisher } from "../publishers/steem";
import { TelegramPublisher } from "../publishers/telegram";
import { ThreadsPublisher } from "../publishers/threads";
import { TikTokPublisher } from "../publishers/tiktok";
import { VimeoPublisher } from "../publishers/vimeo";
import { WordPressPublisher } from "../publishers/wordpress";
import { XPublisher } from "../publishers/x";
import { YouTubePublisher } from "../publishers/youtube";

import type { MediaRequirement } from "../publishers/base";
import type { Platform } from "../types/post";

/**
 * Gets the media requirement for a platform by reading it from the publisher class
 * @param platform - The platform to check
 * @returns The media requirement for the platform
 */
export function getPlatformMediaRequirement(platform: Platform): MediaRequirement {
  switch (platform) {
    case "youtube": {
      return YouTubePublisher.mediaRequirement;
    }
    case "x": {
      return XPublisher.mediaRequirement;
    }
    case "facebook": {
      return FacebookPublisher.mediaRequirement;
    }
    case "tiktok": {
      return TikTokPublisher.mediaRequirement;
    }
    case "instagram": {
      return InstagramPublisher.mediaRequirement;
    }
    case "telegram": {
      return TelegramPublisher.mediaRequirement;
    }
    case "linkedin": {
      return LinkedInPublisher.mediaRequirement;
    }
    case "pinterest": {
      return PinterestPublisher.mediaRequirement;
    }
    case "peertube": {
      return PeerTubePublisher.mediaRequirement;
    }
    case "steem": {
      return SteemPublisher.mediaRequirement;
    }
    case "vimeo": {
      return VimeoPublisher.mediaRequirement;
    }
    case "bluesky": {
      return BlueskyPublisher.mediaRequirement;
    }
    case "threads": {
      return ThreadsPublisher.mediaRequirement;
    }
    case "wordpress": {
      return WordPressPublisher.mediaRequirement;
    }
    case "discord": {
      return DiscordPublisher.mediaRequirement;
    }
    case "github": {
      return GitHubPublisher.mediaRequirement;
    }
    case "farcaster": {
      return FarcasterPublisher.mediaRequirement;
    }
    case "matrix": {
      return MatrixPublisher.mediaRequirement;
    }
    case "nostr": {
      return NostrPublisher.mediaRequirement;
    }
    case "discourse": {
      return DiscoursePublisher.mediaRequirement;
    }
    case "hive": {
      return HivePublisher.mediaRequirement;
    }
    case "lemmy": {
      return LemmyPublisher.mediaRequirement;
    }
    case "mastodon": {
      return MastodonPublisher.mediaRequirement;
    }
    case "misskey": {
      return MisskeyPublisher.mediaRequirement;
    }
    case "forem": {
      return ForemPublisher.mediaRequirement;
    }
  }
}

/**
 * Gets the media requirements for a set of platforms
 * @param platforms - Array of platforms to check
 * @returns Object indicating if any platform needs path, url, or both
 */
export function getPlatformRequirements(platforms: Platform[]): {
  needsPath: boolean;
  needsUrl: boolean;
  needsEither: boolean;
} {
  let needsPath = false;
  let needsUrl = false;
  let needsEither = false;

  for (const platform of platforms) {
    const requirement = getPlatformMediaRequirement(platform);
    switch (requirement) {
      case "path": {
        needsPath = true;

        break;
      }
      case "url": {
        needsUrl = true;

        break;
      }
      case "either": {
        needsEither = true;

        break;
      }
      // No default
    }
  }

  return { needsPath, needsUrl, needsEither };
}

// Re-export MediaRequirement type for convenience
export type { MediaRequirement } from "../publishers/base";
