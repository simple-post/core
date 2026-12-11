import * as z from "zod";

/** Platforms the preview renders. Likes and comments are limited further by FEED_ACTIONS. */
export const FEED_PLATFORMS = [
  "x",
  "bluesky",
  "threads",
  "linkedin",
  "facebook",
  "instagram",
  "tiktok",
  "youtube",
  "telegram",
  "pinterest",
  "forem",
] as const;
export type FeedPlatform = (typeof FEED_PLATFORMS)[number];

/** What SimplePost can do with another person's post, by platform. */
export const FEED_ACTIONS: Readonly<Record<FeedPlatform, { like: boolean; reply: boolean }>> = {
  x: { like: true, reply: true },
  bluesky: { like: true, reply: true },
  threads: { like: false, reply: true },
  linkedin: { like: false, reply: false },
  facebook: { like: false, reply: false },
  instagram: { like: false, reply: false },
  tiktok: { like: false, reply: false },
  youtube: { like: false, reply: false },
  telegram: { like: false, reply: false },
  pinterest: { like: false, reply: false },
  forem: { like: false, reply: false },
};

const webUrl = z
  .url({ protocol: /^https?$/u })
  .max(2048)
  .describe("Public http(s) URL. Media and avatars load directly from this address in the user's browser.");

const datetime = z.iso.datetime({ offset: true });

const authorSchema = z
  .object({
    displayName: z.string().trim().max(200).optional().describe("Display name, such as Ada Lovelace."),
    username: z
      .string()
      .trim()
      .max(200)
      .optional()
      .describe("Handle without the @, such as ada. Bluesky handles include the domain."),
    profilePictureUrl: webUrl.optional(),
  })
  .refine((author) => author.displayName || author.username, "Provide a displayName or username for the author.");

const mediaSchema = z.object({
  type: z.enum(["image", "video"]),
  url: webUrl.describe("Full-size image or playable video URL."),
  thumbnailUrl: webUrl.optional().describe("Poster image for videos."),
  width: z.number().int().positive().max(20_000).optional(),
  height: z.number().int().positive().max(20_000).optional(),
  alt: z.string().max(2000).optional(),
});

const embeddedPostSchema = z.object({
  author: authorSchema,
  text: z.string().max(25_000).default(""),
  media: z.array(mediaSchema).max(10).optional(),
  publishedAt: datetime.optional(),
  url: webUrl.optional(),
  unavailable: z.boolean().optional().describe("True when the post was deleted, is private, or cannot be loaded."),
});

const parentPostSchema = embeddedPostSchema.extend({
  quote: embeddedPostSchema.optional().describe("Post quoted by this parent."),
});

const blueskyPostUri = /^at:\/\/did:[a-z0-9:.%-]+\/app\.bsky\.feed\.post\/[A-Za-z0-9._~:-]+$/iu;
const blueskySchema = z.object({
  cid: z.string().trim().min(1).max(200).describe("CID of this post."),
  rootUri: z
    .string()
    .trim()
    .regex(blueskyPostUri)
    .max(500)
    .optional()
    .describe("AT URI of the thread root, when this post is a reply."),
  rootCid: z.string().trim().min(1).max(200).optional().describe("CID of the thread root, when this post is a reply."),
});

export function xPostId(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const { hostname, pathname } = new URL(url);
    if (!/^(?:www\.|mobile\.)?(?:x|twitter)\.com$/u.test(hostname)) return undefined;
    return /\/status(?:es)?\/(\d{1,30})(?:\/|$)/u.exec(pathname)?.[1];
  } catch {
    return undefined;
  }
}

export const addFeedPostSchema = z
  .object({
    platform: z.enum(FEED_PLATFORMS),
    postId: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .optional()
      .describe(
        "The post's ID on the platform: the X post ID, the Bluesky at:// URI or the Threads media ID. Required to like or comment from the Feed. For X it can be omitted when url is a status URL.",
      ),
    url: webUrl.optional().describe("Link to the post on the platform."),
    publishedAt: datetime.describe("When the post was published, as ISO 8601 with a time zone. Orders the Feed."),
    author: authorSchema,
    text: z.string().max(25_000).default("").describe("Full post text, exactly as published."),
    media: z.array(mediaSchema).max(20).optional(),
    thread: z
      .array(z.object({ text: z.string().max(25_000).default(""), media: z.array(mediaSchema).max(10).optional() }))
      .max(25)
      .optional()
      .describe("The author's own follow-up posts in the same thread, in order."),
    replyTo: z
      .array(parentPostSchema)
      .max(10)
      .optional()
      .describe("Posts this post replies to, oldest first. The last entry is the direct parent."),
    quote: embeddedPostSchema.optional().describe("The post this post quotes or reshares."),
    bluesky: blueskySchema.optional().describe("Bluesky references needed to comment. Omit for other platforms."),
    dedupeKey: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .optional()
      .describe("Stable key for posts without a postId or url. Adding the same post twice is ignored."),
  })
  .superRefine((input, context) => {
    if (input.platform === "x" && input.postId) {
      const linkedId = xPostId(input.url);
      if (linkedId && input.postId !== linkedId)
        context.addIssue({ code: "custom", path: ["postId"], message: "X post ID must match the status URL." });
    }
    if (input.platform === "bluesky" && input.bluesky) {
      const { rootUri, rootCid } = input.bluesky;
      if ((input.replyTo?.length || rootUri || rootCid) && (!rootUri || !rootCid))
        context.addIssue({
          code: "custom",
          path: ["bluesky"],
          message: "Bluesky replies need both the thread root URI and CID.",
        });
    }
    if (input.platform === "x" && input.postId && !/^\d{1,30}$/u.test(input.postId))
      context.addIssue({ code: "custom", path: ["postId"], message: "X post IDs are numeric." });
    if (input.platform === "bluesky" && input.postId && !blueskyPostUri.test(input.postId))
      context.addIssue({
        code: "custom",
        path: ["postId"],
        message: "Bluesky post IDs are at:// URIs of app.bsky.feed.post records.",
      });
    if (input.platform === "threads" && input.postId && !/^\d{1,40}$/u.test(input.postId))
      context.addIssue({ code: "custom", path: ["postId"], message: "Threads media IDs are numeric." });
  });

export type AddFeedPostInput = z.infer<typeof addFeedPostSchema>;

export const feedItemIdSchema = z.string().min(1).max(100);
export const feedAccountIdSchema = z.string().trim().min(1).max(100);

export const feedReplySchema = z.object({
  body: z.string().trim().min(1).max(5000),
  accountId: feedAccountIdSchema,
});

export const feedLikeSchema = z.object({ accountId: feedAccountIdSchema });
