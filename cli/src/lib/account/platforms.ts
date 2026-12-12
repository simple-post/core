import { DEFAULT_OAUTH_REDIRECT_URI, META_OAUTH_REDIRECT_URI } from "../constants.js";

import type { Platform } from "@simple-post/sdk";

export type AccountPlatform = Platform;

/**
 * Protocol description of a platform's OAuth flow. The CLI never ships its
 * own client credentials: the client ID and (when needed) client secret
 * always come from the user's environment. See `resolveOAuthAppInputs`.
 */
export interface OAuthAppConfig {
  authorizationUrl: string;
  clientIdAuthorizeParameter?: string;
  clientIdTokenParameter?: string;
  /** Whether the platform's token endpoint requires a client secret. */
  clientSecretRequired: boolean;
  /** Where the user registers their own developer app. */
  developerPortalUrl: string;
  extraAuthorizationParams?: Record<string, string>;
  pkce: boolean;
  /** RFC 7636 uses base64url; TikTok Login Kit for desktop expects hex-encoded SHA-256. */
  pkceChallengeEncoding?: "base64url" | "hex";
  redirectUri: string;
  scopeSeparator?: " " | ",";
  scopes: string[];
  /**
   * How the client secret is sent when one is available. Platforms without
   * it (custom exchanges like Meta OIDC + PKCE or Bluesky) never use a secret.
   */
  tokenAuthMethod?: "basic" | "client_secret_post";
  tokenUrl: string;
}

export interface AccountPlatformConfig {
  connectDescription: string;
  displayName: string;
  oauthApp?: OAuthAppConfig;
  platform: AccountPlatform;
}

const DEFAULT_X_SCOPES = ["tweet.read", "tweet.write", "users.read", "offline.access", "media.write"];

const ACCOUNT_PLATFORM_CONFIGS = {
  x: {
    connectDescription: "Connect X with your own X developer app.",
    displayName: "X",
    oauthApp: {
      authorizationUrl: "https://x.com/i/oauth2/authorize",
      clientSecretRequired: false,
      developerPortalUrl: "https://developer.x.com/en/portal/dashboard",
      pkce: true,
      redirectUri: DEFAULT_OAUTH_REDIRECT_URI,
      scopes: DEFAULT_X_SCOPES,
      tokenAuthMethod: "basic",
      tokenUrl: "https://api.x.com/2/oauth2/token",
    },
    platform: "x",
  },
  youtube: {
    connectDescription: "Legacy local YouTube account.",
    displayName: "YouTube",
    platform: "youtube",
  },
  facebook: {
    connectDescription: "Connect a Facebook Page with your own Meta developer app.",
    displayName: "Facebook",
    oauthApp: {
      authorizationUrl: "https://www.facebook.com/v25.0/dialog/oauth",
      clientSecretRequired: false,
      developerPortalUrl: "https://developers.facebook.com/apps",
      pkce: true,
      redirectUri: META_OAUTH_REDIRECT_URI,
      scopes: ["openid", "public_profile", "pages_show_list", "pages_manage_posts", "business_management"],
      tokenUrl: "https://graph.facebook.com/v25.0/oauth/access_token",
    },
    platform: "facebook",
  },
  instagram: {
    connectDescription: "Connect Instagram via Facebook Login with your own Meta developer app.",
    displayName: "Instagram",
    oauthApp: {
      authorizationUrl: "https://www.facebook.com/v25.0/dialog/oauth",
      clientSecretRequired: false,
      developerPortalUrl: "https://developers.facebook.com/apps",
      pkce: true,
      redirectUri: META_OAUTH_REDIRECT_URI,
      scopes: [
        "openid",
        "public_profile",
        "pages_show_list",
        "pages_manage_posts",
        "business_management",
        "instagram_basic",
        "instagram_content_publish",
        "pages_read_engagement",
      ],
      tokenUrl: "https://graph.facebook.com/v25.0/oauth/access_token",
    },
    platform: "instagram",
  },
  tiktok: {
    connectDescription: "Connect TikTok with your own TikTok developer app.",
    displayName: "TikTok",
    oauthApp: {
      authorizationUrl: "https://www.tiktok.com/v2/auth/authorize/",
      clientIdAuthorizeParameter: "client_key",
      clientIdTokenParameter: "client_key",
      clientSecretRequired: true,
      developerPortalUrl: "https://developers.tiktok.com/apps",
      pkce: true,
      pkceChallengeEncoding: "hex",
      redirectUri: DEFAULT_OAUTH_REDIRECT_URI,
      scopeSeparator: ",",
      scopes: ["video.upload", "video.publish"],
      tokenAuthMethod: "client_secret_post",
      tokenUrl: "https://open.tiktokapis.com/v2/oauth/token/",
    },
    platform: "tiktok",
  },
  bluesky: {
    connectDescription: "Connect Bluesky with your own hosted OAuth client metadata.",
    displayName: "Bluesky",
    oauthApp: {
      authorizationUrl: "https://bsky.social/oauth/authorize",
      clientSecretRequired: false,
      developerPortalUrl: "https://atproto.com/specs/oauth",
      pkce: true,
      redirectUri: DEFAULT_OAUTH_REDIRECT_URI,
      scopes: ["atproto", "transition:generic"],
      tokenUrl: "https://bsky.social/oauth/token",
    },
    platform: "bluesky",
  },
  threads: {
    connectDescription: "Connect Threads with your own Meta developer app.",
    displayName: "Threads",
    oauthApp: {
      authorizationUrl: "https://threads.net/oauth/authorize",
      clientSecretRequired: true,
      developerPortalUrl: "https://developers.facebook.com/apps",
      pkce: false,
      redirectUri: META_OAUTH_REDIRECT_URI,
      scopes: ["threads_basic", "threads_content_publish"],
      tokenAuthMethod: "client_secret_post",
      tokenUrl: "https://graph.threads.net/oauth/access_token",
    },
    platform: "threads",
  },
  linkedin: {
    connectDescription: "Connect LinkedIn with your own LinkedIn developer app.",
    displayName: "LinkedIn",
    oauthApp: {
      authorizationUrl: "https://www.linkedin.com/oauth/v2/authorization",
      clientSecretRequired: true,
      developerPortalUrl: "https://www.linkedin.com/developers/apps",
      pkce: false,
      redirectUri: DEFAULT_OAUTH_REDIRECT_URI,
      scopes: ["openid", "profile", "email", "w_member_social"],
      tokenAuthMethod: "client_secret_post",
      tokenUrl: "https://www.linkedin.com/oauth/v2/accessToken",
    },
    platform: "linkedin",
  },
  pinterest: {
    connectDescription: "Connect Pinterest with your own Pinterest developer app.",
    displayName: "Pinterest",
    oauthApp: {
      authorizationUrl: "https://www.pinterest.com/oauth/",
      clientSecretRequired: true,
      developerPortalUrl: "https://developers.pinterest.com/apps",
      pkce: false,
      redirectUri: DEFAULT_OAUTH_REDIRECT_URI,
      // pins:read is required to read pin analytics.
      scopes: ["pins:read", "pins:write", "boards:read", "user_accounts:read"],
      tokenAuthMethod: "basic",
      tokenUrl: "https://api.pinterest.com/v5/oauth/token",
    },
    platform: "pinterest",
  },
  telegram: {
    connectDescription: "Connect a Telegram bot and chat/channel with a bot token and chat ID.",
    displayName: "Telegram",
    platform: "telegram",
  },
  discord: { connectDescription: "Publish to a server channel.", displayName: "Discord", platform: "discord" },
  github: {
    connectDescription: "Publish to a repository discussion category.",
    displayName: "GitHub Discussions",
    platform: "github",
  },
  farcaster: {
    connectDescription: "Publish casts through your Snapchain node.",
    displayName: "Farcaster",
    platform: "farcaster",
  },
  matrix: { connectDescription: "Post in a public Matrix room.", displayName: "Matrix", platform: "matrix" },
  nostr: {
    connectDescription: "Publish signed public notes to your Nostr relays.",
    displayName: "Nostr",
    platform: "nostr",
  },
  lemmy: {
    connectDescription: "Publish to a Lemmy community from your home server.",
    displayName: "Lemmy",
    platform: "lemmy",
  },
  hive: { connectDescription: "Publish public Markdown posts on Hive.", displayName: "Hive", platform: "hive" },
  discourse: {
    connectDescription: "Publish topics in a forum category.",
    displayName: "Discourse",
    platform: "discourse",
  },
  wordpress: {
    connectDescription: "Connect a WordPress.com site with your own WordPress.com app.",
    displayName: "WordPress.com",
    platform: "wordpress",
    oauthApp: {
      authorizationUrl: "https://public-api.wordpress.com/oauth2/authorize",
      clientSecretRequired: true,
      developerPortalUrl: "https://developer.wordpress.com/apps/",
      pkce: false,
      redirectUri: DEFAULT_OAUTH_REDIRECT_URI,
      scopes: ["sites", "posts", "taxonomy", "media"],
      tokenAuthMethod: "client_secret_post",
      tokenUrl: "https://public-api.wordpress.com/oauth2/token",
    },
  },
  mastodon: {
    connectDescription: "Connect a Mastodon server using your own access token.",
    displayName: "Mastodon",
    platform: "mastodon",
  },
  misskey: {
    connectDescription: "Connect a Misskey server using your own access token.",
    displayName: "Misskey",
    platform: "misskey",
  },
  peertube: {
    connectDescription: "Connect a PeerTube channel using a dedicated refresh token.",
    displayName: "PeerTube",
    platform: "peertube",
  },
  steem: {
    connectDescription: "Connect Steemit with a dedicated Steem posting key.",
    displayName: "Steem",
    platform: "steem",
  },
  vimeo: {
    connectDescription: "Connect a Vimeo account with an authenticated personal access token.",
    displayName: "Vimeo",
    platform: "vimeo",
  },
  forem: {
    connectDescription: "Connect DEV or another Forem with an API key.",
    displayName: "DEV/Forem",
    platform: "forem",
  },
} satisfies Record<AccountPlatform, AccountPlatformConfig>;

/**
 * Extra permissions for reading analytics with your own developer app. They
 * are opt-in through SIMPLEPOST_ANALYTICS_SCOPES (a platform list or "all")
 * because requesting a permission your app has not enabled makes the whole
 * login fail. See docs/post-analytics/platform-permissions.md.
 */
export const ANALYTICS_SCOPES: Partial<Record<AccountPlatform, string[]>> = {
  wordpress: ["stats"],
  facebook: ["pages_read_engagement", "read_insights"],
  instagram: ["instagram_manage_insights"],
  threads: ["threads_manage_insights"],
  tiktok: ["video.list", "user.info.stats"],
  linkedin: ["r_member_postAnalytics", "r_member_profileAnalytics"],
};

export function analyticsScopesEnabled(platform: AccountPlatform): boolean {
  const raw = (process.env.SIMPLEPOST_ANALYTICS_SCOPES ?? "").trim().toLowerCase();
  if (!raw) return false;
  if (raw === "all" || raw === "true" || raw === "1") return true;
  return raw.split(/[\s,]+/).includes(platform);
}

export function getAccountPlatformConfig(platform: AccountPlatform): AccountPlatformConfig {
  const config: AccountPlatformConfig = ACCOUNT_PLATFORM_CONFIGS[platform];
  const app = config.oauthApp;
  const extra = ANALYTICS_SCOPES[platform];
  if (!app || !extra || !analyticsScopesEnabled(platform)) return config;
  return {
    ...config,
    oauthApp: { ...app, scopes: [...app.scopes, ...extra.filter((scope) => !app.scopes.includes(scope))] },
  };
}

export function assertCliPlatformSupported<T extends string | undefined>(
  platform: T,
): asserts platform is Exclude<T, "youtube"> {
  if (platform === "youtube")
    throw Object.assign(new Error("YOUTUBE_NOT_SUPPORTED: YouTube is unavailable through the SimplePost CLI."), {
      code: "YOUTUBE_NOT_SUPPORTED",
    });
}

export function getAccountPlatformOptions(): Array<{
  description: string;
  label: string;
  value: AccountPlatform;
}> {
  return (Object.values(ACCOUNT_PLATFORM_CONFIGS) as AccountPlatformConfig[])
    .filter((platform) => platform.platform !== "youtube")
    .map((platform) => ({
      description: platform.connectDescription,
      label: platform.displayName,
      value: platform.platform,
    }));
}

export function getAccountPlatformValues(): AccountPlatform[] {
  return Object.keys(ACCOUNT_PLATFORM_CONFIGS) as AccountPlatform[];
}

export function isAccountPlatform(value: string): value is AccountPlatform {
  return value in ACCOUNT_PLATFORM_CONFIGS;
}

export function getClientIdEnvVar(platform: AccountPlatform): string {
  return `SIMPLE_POST_${platform.toUpperCase()}_CLIENT_ID`;
}

export function getClientSecretEnvVar(platform: AccountPlatform): string {
  return `SIMPLE_POST_${platform.toUpperCase()}_CLIENT_SECRET`;
}

export function getRedirectUriEnvVar(platform: AccountPlatform): string {
  return `SIMPLE_POST_${platform.toUpperCase()}_REDIRECT_URI`;
}

/** True when the environment carries the user's own OAuth app for the platform. */
export function hasOAuthAppEnvConfig(platform: AccountPlatform): boolean {
  const config = getAccountPlatformConfig(platform).oauthApp;
  if (!config) {
    return false;
  }

  if (!process.env[getClientIdEnvVar(platform)]) {
    return false;
  }

  return config.clientSecretRequired ? Boolean(process.env[getClientSecretEnvVar(platform)]) : true;
}
