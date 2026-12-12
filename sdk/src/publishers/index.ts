import { BlueskyPublisher } from "./bluesky";
import { DiscordPublisher } from "./discord";
import { DiscoursePublisher } from "./discourse";
import { FacebookPublisher } from "./facebook";
import { FarcasterPublisher } from "./farcaster";
import { ForemPublisher } from "./forem";
import { GitHubPublisher } from "./github";
import { HivePublisher } from "./hive";
import { InstagramPublisher } from "./instagram";
import { LemmyPublisher } from "./lemmy";
import { LinkedInPublisher } from "./linkedin";
import { MastodonPublisher } from "./mastodon";
import { MatrixPublisher } from "./matrix";
import { MisskeyPublisher } from "./misskey";
import { NostrPublisher } from "./nostr";
import { PeerTubePublisher } from "./peertube";
import { PinterestPublisher } from "./pinterest";
import { SteemPublisher } from "./steem";
import { TelegramPublisher } from "./telegram";
import { ThreadsPublisher } from "./threads";
import { TikTokPublisher } from "./tiktok";
import { VimeoPublisher } from "./vimeo";
import { WordPressPublisher } from "./wordpress";
import { XPublisher } from "./x";
import { YouTubePublisher } from "./youtube";

import type { Publisher } from "./base";
import type { Platform, PostOptionsWithCredentials } from "../types/post";

export const getPublisher = (platform: Platform, options?: PostOptionsWithCredentials): Publisher => {
  switch (platform) {
    case "x": {
      return new XPublisher(options);
    }
    case "youtube": {
      return new YouTubePublisher(options);
    }
    case "facebook": {
      return new FacebookPublisher(options);
    }
    case "instagram": {
      return new InstagramPublisher(options);
    }
    case "telegram": {
      return new TelegramPublisher(options);
    }
    case "tiktok": {
      return new TikTokPublisher(options);
    }
    case "peertube": {
      return new PeerTubePublisher(options);
    }
    case "steem": {
      return new SteemPublisher(options);
    }
    case "vimeo": {
      return new VimeoPublisher(options);
    }
    case "bluesky": {
      return new BlueskyPublisher(options);
    }
    case "threads": {
      return new ThreadsPublisher(options);
    }
    case "linkedin": {
      return new LinkedInPublisher(options);
    }
    case "pinterest": {
      return new PinterestPublisher(options);
    }
    case "discord": {
      return new DiscordPublisher(options);
    }
    case "github": {
      return new GitHubPublisher(options);
    }
    case "farcaster": {
      return new FarcasterPublisher(options);
    }
    case "matrix": {
      return new MatrixPublisher(options);
    }
    case "nostr": {
      return new NostrPublisher(options);
    }
    case "discourse": {
      return new DiscoursePublisher(options);
    }
    case "hive": {
      return new HivePublisher(options);
    }
    case "lemmy": {
      return new LemmyPublisher(options);
    }
    case "wordpress": {
      return new WordPressPublisher(options);
    }
    case "mastodon": {
      return new MastodonPublisher(options);
    }
    case "misskey": {
      return new MisskeyPublisher(options);
    }
    case "forem": {
      return new ForemPublisher(options);
    }
  }

  throw new Error(`Publisher for platform ${platform} not found`);
};
