import { BlueskyAuthProvider } from "./bluesky.js";
import { DiscordAuthProvider } from "./discord.js";
import { DiscourseAuthProvider } from "./discourse.js";
import { FacebookAuthProvider } from "./facebook.js";
import { FarcasterAuthProvider } from "./farcaster.js";
import { ForemAuthProvider } from "./forem.js";
import { GitHubAuthProvider } from "./github.js";
import { HiveAuthProvider } from "./hive.js";
import { InstagramAuthProvider } from "./instagram.js";
import { LemmyAuthProvider } from "./lemmy.js";
import { LinkedInAuthProvider } from "./linkedin.js";
import { MastodonAuthProvider } from "./mastodon.js";
import { MatrixAuthProvider } from "./matrix.js";
import { MisskeyAuthProvider } from "./misskey.js";
import { NostrAuthProvider } from "./nostr.js";
import { PeerTubeAuthProvider } from "./peertube.js";
import { PinterestAuthProvider } from "./pinterest.js";
import { SteemAuthProvider } from "./steem.js";
import { TelegramAuthProvider } from "./telegram.js";
import { ThreadsAuthProvider } from "./threads.js";
import { TikTokAuthProvider } from "./tiktok.js";
import { VimeoAuthProvider } from "./vimeo.js";
import { WordPressAuthProvider } from "./wordpress.js";
import { XAuthProvider } from "./x.js";

import { assertCliPlatformSupported } from "../account/platforms.js";

import type { AuthProvider } from "./provider.js";
import type { AccountPlatform } from "../account/platforms.js";

const AUTH_PROVIDERS = {
  x: new XAuthProvider(),
  facebook: new FacebookAuthProvider(),
  instagram: new InstagramAuthProvider(),
  tiktok: new TikTokAuthProvider(),
  peertube: new PeerTubeAuthProvider(),
  steem: new SteemAuthProvider(),
  vimeo: new VimeoAuthProvider(),
  bluesky: new BlueskyAuthProvider(),
  threads: new ThreadsAuthProvider(),
  linkedin: new LinkedInAuthProvider(),
  pinterest: new PinterestAuthProvider(),
  telegram: new TelegramAuthProvider(),
  discord: new DiscordAuthProvider(),
  github: new GitHubAuthProvider(),
  farcaster: new FarcasterAuthProvider(),
  matrix: new MatrixAuthProvider(),
  nostr: new NostrAuthProvider(),
  discourse: new DiscourseAuthProvider(),
  hive: new HiveAuthProvider(),
  lemmy: new LemmyAuthProvider(),
  mastodon: new MastodonAuthProvider(),
  misskey: new MisskeyAuthProvider(),
  forem: new ForemAuthProvider(),
  wordpress: new WordPressAuthProvider(),
} satisfies Record<Exclude<AccountPlatform, "youtube">, AuthProvider>;

export function getAuthProvider(platform: AccountPlatform): AuthProvider {
  assertCliPlatformSupported(platform);
  return AUTH_PROVIDERS[platform];
}
