/**
 * Platform name aliasing and public post URL construction, shared by every
 * SimplePost surface (HTTP server, scheduler, MCP). Browser-safe: no Node
 * imports.
 */

import type { Platform } from "./types/post";

const PLATFORM_MAP: Record<string, Platform> = {
  x: "x",
  twitter: "x",
  youtube: "youtube",
  telegram: "telegram",
  facebook: "facebook",
  instagram: "instagram",
  tiktok: "tiktok",
  bluesky: "bluesky",
  threads: "threads",
  linkedin: "linkedin",
  pinterest: "pinterest",
  forem: "forem",
};

/** Maps stored platform names (including aliases like "twitter") to SDK platform ids. */
export function mapPlatformName(platform: string): Platform {
  return PLATFORM_MAP[platform.toLowerCase()] || (platform.toLowerCase() as Platform);
}

const PLATFORM_LABELS: Partial<Record<Platform, string>> = {
  x: "X",
  youtube: "YouTube",
  telegram: "Telegram",
  facebook: "Facebook",
  instagram: "Instagram",
  tiktok: "TikTok",
  bluesky: "Bluesky",
  threads: "Threads",
  linkedin: "LinkedIn",
  pinterest: "Pinterest",
  forem: "Forem",
};

/** The platform's own spelling, for messages people read. */
export function platformLabel(platform: Platform): string {
  return PLATFORM_LABELS[platform] ?? platform;
}

/**
 * Platforms where SimplePost can issue a native repost/reshare of an
 * already-published post (retweet, Bluesky repost, Threads repost, LinkedIn
 * reshare). Lives here — rather than in the Zod-based types/api module — so
 * browser bundles can import it without pulling in the Node-only parts of the
 * SDK barrel (e.g. the S3/`node:fs` utilities).
 */
export const REPOST_CAPABLE_PLATFORMS = ["x", "bluesky", "threads", "linkedin"] as const;
export type RepostCapablePlatform = (typeof REPOST_CAPABLE_PLATFORMS)[number];

export function isRepostCapablePlatform(platform: string): platform is RepostCapablePlatform {
  return (REPOST_CAPABLE_PLATFORMS as readonly string[]).includes(platform);
}

/** Platforms with native thread / reply support today. Browser-safe, like the repost list above. */
export const THREAD_CAPABLE_PLATFORMS = ["x", "bluesky", "threads", "telegram"] as const;
export type ThreadCapablePlatform = (typeof THREAD_CAPABLE_PLATFORMS)[number];

export function isThreadCapablePlatform(platform: string): platform is ThreadCapablePlatform {
  return (THREAD_CAPABLE_PLATFORMS as readonly string[]).includes(platform);
}

/** Platforms where SimplePost can attach a native quoted post to new content. */
export const QUOTE_CAPABLE_PLATFORMS = ["x", "bluesky", "threads", "linkedin"] as const;
export type QuoteCapablePlatform = (typeof QUOTE_CAPABLE_PLATFORMS)[number];

export function isQuoteCapablePlatform(platform: string): platform is QuoteCapablePlatform {
  return (QUOTE_CAPABLE_PLATFORMS as readonly string[]).includes(platform);
}

/** Platforms where SimplePost can attach a native PDF document carousel. */
export const DOCUMENT_CAPABLE_PLATFORMS = ["linkedin"] as const;
export type DocumentCapablePlatform = (typeof DOCUMENT_CAPABLE_PLATFORMS)[number];

export function isDocumentCapablePlatform(platform: string): platform is DocumentCapablePlatform {
  return (DOCUMENT_CAPABLE_PLATFORMS as readonly string[]).includes(platform);
}

/**
 * Platforms whose APIs support posting a first comment/reply on a newly published
 * post. Browser-safe so web composer and previews can import directly.
 */
export const FIRST_COMMENT_CAPABLE_PLATFORMS = [
  "x",
  "bluesky",
  "threads",
  "linkedin",
  "telegram",
  "facebook",
  "instagram",
  "youtube",
] as const;
export type FirstCommentCapablePlatform = (typeof FIRST_COMMENT_CAPABLE_PLATFORMS)[number];

export function isFirstCommentCapablePlatform(platform: string): platform is FirstCommentCapablePlatform {
  return (FIRST_COMMENT_CAPABLE_PLATFORMS as readonly string[]).includes(mapPlatformName(platform));
}

/**
 * Platforms whose default SimplePost OAuth/connection permissions already allow
 * posting a first comment without requesting additional scopes.
 */
export const FIRST_COMMENT_DEFAULT_SCOPE_PLATFORMS = ["x", "bluesky", "threads", "linkedin", "telegram"] as const;
export type FirstCommentDefaultScopePlatform = (typeof FIRST_COMMENT_DEFAULT_SCOPE_PLATFORMS)[number];

/**
 * Extra OAuth scopes required to post a first comment on platforms where the
 * default publish grant does not include comment-write permissions. Any listed
 * scope satisfies the requirement (e.g. Instagram Login vs Facebook Login).
 */
export const FIRST_COMMENT_REQUIRED_SCOPES: Readonly<Partial<Record<FirstCommentCapablePlatform, readonly string[]>>> =
  {
    facebook: ["pages_manage_engagement"],
    instagram: ["instagram_business_manage_comments", "instagram_manage_comments"],
    youtube: ["https://www.googleapis.com/auth/youtube.force-ssl"],
  };

/** Maximum first-comment character counts per platform. */
export const FIRST_COMMENT_MAX_LENGTHS: Readonly<Record<FirstCommentCapablePlatform, number>> = {
  x: 280,
  bluesky: 300,
  threads: 500,
  linkedin: 1250,
  instagram: 2200,
  telegram: 4096,
  facebook: 8000,
  youtube: 10_000,
};

export function getFirstCommentMaxLength(platform: string): number | undefined {
  const mapped = mapPlatformName(platform);
  if (!isFirstCommentCapablePlatform(mapped)) return undefined;
  return FIRST_COMMENT_MAX_LENGTHS[mapped];
}

/**
 * Checks whether a connected account's granted scope string allows posting a
 * first comment on the given platform. Platforms covered by SimplePost's default
 * permissions always return true. Platforms that require an opt-in scope
 * (Facebook, Instagram, YouTube) return true only when one of their required
 * comment-write scopes is present on the token.
 */
export function hasFirstCommentPermission(platform: string, scope?: string | null): boolean {
  const mapped = mapPlatformName(platform);
  if (!isFirstCommentCapablePlatform(mapped)) return false;
  const required = FIRST_COMMENT_REQUIRED_SCOPES[mapped];
  if (!required || required.length === 0) return true;
  if (!scope) return false;
  const granted = new Set(scope.split(/[\s,]+/u).filter(Boolean));
  return required.some((entry) => granted.has(entry));
}

export interface PostUrlContext {
  username?: string;
  platformAccountId?: string;
  mediaType?: "image" | "video" | "document";
  publishMode?: "public" | "draft";
}

/**
 * Builds the public URL for a published post from its platform post id.
 * Returns undefined when no working public URL can be constructed — callers
 * should prefer a permalink returned by the publisher when available.
 */
export function generatePostUrl(platform: string, postId: string, ctx: PostUrlContext = {}): string | undefined {
  const platformLower = platform.toLowerCase();

  switch (platformLower) {
    case "youtube": {
      return `https://www.youtube.com/watch?v=${postId}`;
    }
    case "x":
    case "twitter": {
      const username = ctx.username || ctx.platformAccountId || "";
      return username ? `https://x.com/${username.replace("@", "")}/status/${postId}` : undefined;
    }
    case "facebook": {
      const pageId = ctx.platformAccountId || "";
      return pageId ? `https://www.facebook.com/${pageId}/posts/${postId}` : undefined;
    }
    case "instagram": {
      // Instagram public URLs require an opaque shortcode (e.g. `DX44yisCEr5`).
      // The Graph API returns a numeric media id which is NOT usable in the
      // /p/ URL — `instagram.com/p/{numericId}/` returns a 404. The publisher
      // populates `result.url` with the proper permalink; if we end up here
      // with a numeric id it means the permalink fetch failed and there's no
      // working URL we can construct.
      if (/^\d+$/.test(postId)) return undefined;
      return `https://www.instagram.com/p/${postId}/`;
    }
    case "tiktok": {
      if (ctx.publishMode === "draft") return undefined;
      // TikTok's Direct Post API returns a `publish_id` like
      // `v_pub_file~v2-1.7635755340554061846` immediately; the real numeric
      // video id is only available after the publish-status poll completes,
      // and for unaudited apps the post is routed to the creator's inbox and
      // no public id ever exists. The video id can never be synthesized from
      // the publish_id, so fall back to the creator's profile URL when only
      // a publish_id is available — the user can still navigate to their
      // post from there.
      const username = ctx.username?.replace("@", "");
      if (!/^\d+$/.test(postId)) return username ? `https://www.tiktok.com/@${username}` : undefined;
      return username
        ? `https://www.tiktok.com/@${username}/${ctx.mediaType === "image" ? "photo" : "video"}/${postId}`
        : undefined;
    }
    case "telegram": {
      // Telegram only has public post URLs for public channels and supergroups.
      // Their numeric IDs start with -100; a person's username never links to a message.
      const chatId = ctx.platformAccountId || "";
      const publicName = chatId.startsWith("-100") ? ctx.username : undefined;
      const handle = chatId.startsWith("@") ? chatId : publicName;
      return handle ? `https://t.me/${handle.replace("@", "")}/${postId}` : undefined;
    }
    case "bluesky": {
      if (postId.startsWith("at://")) {
        const parts = postId.split("/");
        const recordKey = parts.pop();
        if (!recordKey) return undefined;
        const handleOrDid = ctx.username || ctx.platformAccountId || "";
        return handleOrDid ? `https://bsky.app/profile/${handleOrDid.replace("@", "")}/post/${recordKey}` : undefined;
      }
      return undefined;
    }
    case "threads": {
      const username = ctx.username || "";
      return username ? `https://www.threads.com/@${username.replace("@", "")}/post/${postId}` : undefined;
    }
    case "linkedin": {
      // The LinkedIn `/ugcPosts` API returns URNs like
      // `urn:li:ugcPost:7456790957989093376` (or `urn:li:share:...`).
      // LinkedIn's `/feed/update/` URL accepts these URNs as-is and
      // redirects to the actual post page — note that ugcPost and activity
      // URNs have DIFFERENT numeric IDs for the same post, so we cannot
      // synthesize an activity URN by swapping the prefix; we have to pass
      // through whatever the API gave us. Colons must stay raw —
      // percent-encoding them breaks LinkedIn's redirect.
      return `https://www.linkedin.com/feed/update/${postId}`;
    }
    case "pinterest": {
      return `https://www.pinterest.com/pin/${postId}/`;
    }
    default: {
      return undefined;
    }
  }
}
