import { z } from "zod";

import { ImageFitSchema } from "../image-fit";

import type { ThreadsVideoProcessing } from "./threads-processing";

export type LogLevel = "none" | "error" | "warn" | "info";

export const PlatformSchema = z.enum([
  "x",
  "youtube",
  "telegram",
  "facebook",
  "instagram",
  "tiktok",
  "bluesky",
  "threads",
  "linkedin",
  "pinterest",
  "forem",
]);

const BaseImageSchema = z.object({
  type: z.literal("image"),
  id: z.string().optional(),
  contentType: z.string().optional(),
  path: z.string().optional(),
  url: z.url().optional(),
  size: z.number().int().nonnegative().optional(),
  caption: z.string().optional(),
  altText: z.string().trim().max(500).optional(),
});

export const ImageSchema = BaseImageSchema.refine((data) => data.path || data.url, {
  message: "Either path or url must be provided",
});

const BaseVideoSchema = z.object({
  type: z.literal("video"),
  id: z.string().optional(),
  contentType: z.string().optional(),
  path: z.string().optional(),
  url: z.url().optional(),
  size: z.number().int().nonnegative().optional(),
  title: z.string().optional(),
  description: z.string().optional(),
  thumbnailPath: z.string().optional(),
  thumbnailUrl: z.url().optional(),
  durationSec: z.number().nonnegative().optional(),
});

export const VideoSchema = BaseVideoSchema.refine((data) => data.path || data.url, {
  message: "Either path or url must be provided",
});

const BaseDocumentSchema = z.object({
  type: z.literal("document"),
  contentType: z.string().optional(),
  path: z.string().optional(),
  url: z.url().optional(),
  size: z.number().int().nonnegative().optional(),
  title: z.string().trim().max(400).optional(),
  filename: z.string().optional(),
});

export const DocumentSchema = BaseDocumentSchema.refine((data) => data.path || data.url, {
  message: "Either path or url must be provided",
});

export const MediaSchema = z.discriminatedUnion("type", [ImageSchema, VideoSchema, DocumentSchema]);

export const CommonOptionsSchema = z.object({
  logLevel: z.enum(["none", "error", "warn", "info"]).optional(),
  strictMode: z.boolean().optional(),
});

export const XCredentialsSchema = z
  .object({
    clientId: z.string().optional(),
    clientSecret: z.string().optional(),
    accessToken: z.string().optional(),
    refreshToken: z.string().optional(),
    expiresAt: z.number().optional(), // Unix timestamp
    userId: z.string().optional(), // Numeric X user id; lets repost skip the users/me lookup
    username: z.string().optional(), // X handle captured at connect time; included in diagnostics
  })
  .refine((data) => Boolean(data.accessToken) || Boolean(data.clientId && data.refreshToken), {
    message: "X credentials require either accessToken, or clientId + refreshToken (or both)",
  });

const nativeUserId = z.string().regex(/^[0-9]{1,20}$/u);
const instagramUsername = z
  .string()
  .trim()
  .regex(/^@?[A-Za-z0-9._]{1,30}$/u);
const displayName = z
  .string()
  .min(1)
  .max(160)
  .refine((name) => name.trim() === name, "Use a display name without leading or trailing spaces.");
const photoPosition = z.object({
  mediaIndex: z.number().int().min(0),
  mediaId: z.string().min(1).optional().describe("Saved attachment identity for composer tags."),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});
/** Tag and mention options. The published account options omit them, and hosts add them where they are available. */
export const AttributionFields = {
  taggedUserIds: z.array(nativeUserId).max(10).optional().describe("X media tags: numeric X user IDs."),
  instagramTags: z
    .array(photoPosition.partial({ x: true, y: true }).extend({ username: instagramUsername }))
    .max(20)
    .optional(),
  facebookMentions: z
    .array(z.object({ name: displayName, pageId: nativeUserId }))
    .max(30)
    .optional()
    .describe("Facebook feed mentions: use each target Page name once in the post text."),
  facebookTags: z
    .array(photoPosition.extend({ userId: nativeUserId }))
    .max(50)
    .optional(),
  linkedinMentions: z
    .array(
      z.object({
        name: displayName,
        urn: z.string().regex(/^urn:li:(?:person:[A-Za-z0-9_-]+|organization:[0-9]+)$/u),
      }),
    )
    .max(30)
    .optional()
    .describe("Use the exact display name once in the post text for each LinkedIn mention."),
};
export const XOptionsSchema = z.object({
  taggedUserIds: AttributionFields.taggedUserIds,
  replyToId: z.string().optional(),
  credentials: XCredentialsSchema.optional(),
});

export const TelegramOptionsSchema = z.object({
  chatId: z.string(),
  parseMode: z.enum(["HTML", "Markdown", "MarkdownV2"]).optional(),
  replyTo: z.string().optional(),
  credentials: z
    .object({
      botToken: z.string(),
    })
    .optional(),
});

export const YouTubeOptionsSchema = z.object({
  title: z.string().max(100).optional(),
  description: z.string().max(5000).optional(),
  tags: z.array(z.string()).optional(),
  categoryId: z.string().optional(),
  playlistId: z
    .string()
    .optional()
    .describe(
      "Temporarily unavailable for YouTube. Omit this field; add videos to playlists manually in YouTube Studio after publishing.",
    ),
  thumbnailPath: z.string().optional(),
  thumbnailUrl: z.url().optional(),
  selfDeclaredMadeForKids: z.boolean().optional(),
  publishAt: z.string().optional(),
  privacyStatus: z.enum(["public", "private", "unlisted"]).optional(),
  credentials: z
    .union([
      // Option 1: OAuth2 with refresh token (for long-term access)
      z.object({
        clientId: z.string(),
        clientSecret: z.string(),
        refreshToken: z.string(),
      }),
      // Option 2: Direct access token (for short-term access)
      z.object({
        accessToken: z.string(),
      }),
    ])
    .optional(),
});

export const StoryPlacementSchema = z
  .enum(["post", "story", "both"])
  .describe(
    'Instagram and Facebook Page video placement. "post" uses the regular destination (Instagram Reel or Facebook Page video), "story" publishes only a Story, and "both" publishes to both.',
  );

export type StoryPlacement = z.infer<typeof StoryPlacementSchema>;

export const FacebookOptionsSchema = z.object({
  facebookTags: AttributionFields.facebookTags,
  facebookMentions: AttributionFields.facebookMentions,
  placement: StoryPlacementSchema.optional(),
  publishAt: z.string().optional(),
  credentials: z
    .object({
      pageAccessToken: z.string(),
      pageId: z.string(),
    })
    .optional(),
});

export const InstagramUsernameSchema = z
  .string()
  .trim()
  .max(31)
  .describe("Instagram username. A leading @ is optional.");

export const InstagramUserTagSchema = z
  .object({
    username: InstagramUsernameSchema,
    x: z
      .number()
      .min(0)
      .max(1)
      .optional()
      .describe("Distance from the left edge, from 0 to 1. Required on a feed photo."),
    y: z
      .number()
      .min(0)
      .max(1)
      .optional()
      .describe("Distance from the top edge, from 0 to 1. Required on a feed photo."),
    mediaIndex: z
      .number()
      .int()
      .min(0)
      .max(9)
      .optional()
      .describe("Carousel photo index, starting at 0. Required when the post has more than one photo."),
  })
  .describe("Tag a public Instagram account on a photo, Reel, or Story.");

export const InstagramProductTagSchema = z
  .object({
    productId: z.string().describe("Numeric product ID from the account catalog."),
    x: z.number().min(0).max(1).optional().describe("Photo-only distance from the left edge, from 0 to 1."),
    y: z.number().min(0).max(1).optional().describe("Photo-only distance from the top edge, from 0 to 1."),
    mediaIndex: z
      .number()
      .int()
      .min(0)
      .max(9)
      .optional()
      .describe("Carousel item index, starting at 0. Omit to tag the whole carousel."),
  })
  .describe("Tag a catalog product. Requires Instagram connected through a Facebook Page.");

const InstagramPollOptionSchema = z.string().trim().min(1).max(25);

export const InstagramPollSchema = z
  .object({
    optionA: InstagramPollOptionSchema.optional(),
    optionB: InstagramPollOptionSchema.optional(),
    optionC: InstagramPollOptionSchema.optional(),
    optionD: InstagramPollOptionSchema.optional(),
    extended: z.boolean().optional().describe("Leave the poll open instead of closing it after 3 days."),
  })
  .describe(
    "Caption poll for a feed photo, Reel, or carousel. optionD requires optionC. Requires a caption and Instagram connected through a Facebook Page. Stories cannot carry a poll.",
  );

export const InstagramOptionsSchema = z.object({
  instagramTags: AttributionFields.instagramTags,
  placement: StoryPlacementSchema.optional(),
  paidPartnership: z
    .boolean()
    .optional()
    .describe(
      'Instagram via Facebook Login only. Apply the native Paid Partnership label to a photo, carousel, or Reel. Stories cannot carry it; with placement "both", only the feed post or Reel is labeled.',
    ),
  collaborators: z
    .array(InstagramUsernameSchema)
    .min(1)
    .max(3)
    .optional()
    .describe(
      "Up to 3 Instagram usernames invited as collaborators on a feed photo, Reel, or carousel. Not supported on Stories.",
    ),
  userTags: z
    .array(InstagramUserTagSchema)
    .min(1)
    .max(20)
    .optional()
    .describe(
      "Public accounts to tag. Feed photos need x and y. Stories may omit the position. Reels take a username only.",
    ),
  locationId: z
    .string()
    .regex(/^\d+$/u)
    .optional()
    .describe(
      "Numeric Facebook Page ID of a place to tag on a feed photo, Reel, or carousel. The Page must have location data. Not supported on Stories.",
    ),
  shareToFeed: z
    .boolean()
    .optional()
    .describe(
      "Reels and carousels. False keeps a Reel out of the main feed. Meta does not guarantee where it appears.",
    ),
  coverUrl: z
    .url()
    .optional()
    .describe("Public HTTPS JPEG used as the Reel cover. Overrides thumbOffsetMs when both are set."),
  thumbOffsetMs: z
    .number()
    .int()
    .min(0)
    .max(900_000)
    .optional()
    .describe("Milliseconds into a Reel or carousel video to use as the cover frame."),
  audioName: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe("Name for a Reel's original audio. Meta allows renaming it once."),
  trialGraduation: z
    .enum(["MANUAL", "SS_PERFORMANCE"])
    .optional()
    .describe(
      "Publish a Reel as a trial. MANUAL graduates it in the Instagram app. SS_PERFORMANCE graduates it automatically if it performs well.",
    ),
  aiGenerated: z.boolean().optional().describe("Disclose that the post was generated or edited with AI."),
  productTags: z
    .array(InstagramProductTagSchema)
    .min(1)
    .max(5)
    .optional()
    .describe(
      "Up to 5 catalog products. Requires Instagram connected through a Facebook Page and shopping permissions. Not supported on Stories.",
    ),
  brandedContentSponsorIds: z
    .array(z.string().regex(/^\d+$/u))
    .min(1)
    .max(2)
    .optional()
    .describe(
      "Up to 2 numeric Instagram user IDs tagged as brand partners. Requires Instagram connected through a Facebook Page. Not supported on Stories.",
    ),
  poll: InstagramPollSchema.optional(),
  commentPrompt: z
    .boolean()
    .optional()
    .describe(
      "Use the caption as a comment prompt. Requires a caption and Instagram connected through a Facebook Page. Cannot be combined with a poll. Not supported on Stories.",
    ),
  credentials: z
    .object({
      accessToken: z.string(),
      businessAccountId: z.string(),
      graphApi: z.enum(["instagram", "facebook"]).optional(),
      expiresAt: z.number().optional(),
    })
    .optional(),
});

export const TikTokPrivacyLevelSchema = z.enum([
  "PUBLIC_TO_EVERYONE",
  "MUTUAL_FOLLOW_FRIENDS",
  "FOLLOWER_OF_CREATOR",
  "SELF_ONLY",
]);

export const TikTokOptionsSchema = z.object({
  title: z.string().max(2200).optional(),
  description: z.string().max(4000).optional().describe("TikTok photo description; defaults to content.text."),
  autoAddMusic: z.boolean().optional().describe("Let TikTok add recommended music to a directly published photo post."),
  photoCoverIndex: z.number().int().min(0).max(34).optional().describe("Zero-based photo cover index; defaults to 0."),
  publishMode: z
    .enum(["draft", "public"])
    .optional()
    .describe("public: Direct Post; draft: upload to TikTok inbox to edit, add music, and publish manually."),
  privacyLevel: TikTokPrivacyLevelSchema.optional(),
  visibility: z.enum(["public", "friends", "private"]).optional(),
  allowComment: z.boolean().optional(),
  allowDuet: z.boolean().optional(),
  allowStitch: z.boolean().optional(),
  commercialContentDisclosure: z.boolean().optional(),
  discloseYourBrand: z.boolean().optional(),
  discloseBrandedContent: z.boolean().optional(),
  credentials: z
    .object({
      accessToken: z.string(),
    })
    .optional(),
});

export const BlueskyOAuthCredentialsSchema = z.object({
  accessToken: z.string(),
  refreshToken: z.string().optional(),
  expiresAt: z.number().optional(),
  did: z.string(),
  pdsUrl: z.url(),
  tokenUrl: z.string().optional(),
  clientId: z.string().optional(),
  dpopPublicJwk: z.record(z.string(), z.unknown()).optional(),
  dpopPrivateJwk: z.record(z.string(), z.unknown()).optional(),
});

export const BlueskyAppPasswordCredentialsSchema = z.object({
  identifier: z.string(),
  appPassword: z.string(),
  pdsUrl: z.url().optional(),
});

export const BlueskyCredentialsSchema = z.union([BlueskyAppPasswordCredentialsSchema, BlueskyOAuthCredentialsSchema]);

export const BlueskyPostRefSchema = z.object({
  uri: z.string(),
  cid: z.string(),
});

export const BlueskyReplyRefSchema = z.object({
  root: BlueskyPostRefSchema,
  parent: BlueskyPostRefSchema,
});

export const BlueskyOptionsSchema = z.object({
  replyTo: BlueskyReplyRefSchema.optional(),
  credentials: BlueskyCredentialsSchema.optional(),
});

export const ThreadsOptionsSchema = z.object({
  replyToId: z.string().optional(),
  credentials: z
    .object({
      accessToken: z.string(),
      userId: z.string(),
      expiresAt: z.number().optional(),
    })
    .optional(),
});

export const LinkedInOptionsSchema = z.object({
  linkedinMentions: AttributionFields.linkedinMentions,
  visibility: z.enum(["PUBLIC", "CONNECTIONS"]).optional(),
  title: z.string().trim().max(400).optional(),
  credentials: z
    .object({
      accessToken: z.string(),
      memberId: z.string(),
    })
    .optional(),
});

export const PinterestOptionsSchema = z.object({
  // May be supplied by PINTEREST_BOARD_ID; validated after option merging.
  boardId: z.string().optional(),
  title: z.string().optional(),
  description: z.string().optional(),
  link: z.url().optional(),
  altText: z.string().optional(),
  credentials: z
    .object({
      accessToken: z.string(),
    })
    .optional(),
});
export const ForemOptionsSchema = z.object({
  title: z.string().min(1).optional(),
  published: z.boolean().optional(),
  tags: z.array(z.string()).max(4).optional(),
  series: z.string().nullable().optional(),
  canonicalUrl: z.url().nullable().optional(),
  description: z.string().optional(),
  organizationId: z.number().int().positive().nullable().optional(),
  credentials: z.object({ instanceUrl: z.url(), apiKey: z.string().min(1) }).optional(),
});

export const ContentSchema = z.object({
  text: z.string().optional(),
  media: z.array(MediaSchema).optional(),
});

export const PostOptionsSchema = z.object({
  common: CommonOptionsSchema.optional(),
  x: XOptionsSchema.optional(),
  telegram: TelegramOptionsSchema.optional(),
  youtube: YouTubeOptionsSchema.optional(),
  facebook: FacebookOptionsSchema.optional(),
  instagram: InstagramOptionsSchema.optional(),
  tiktok: TikTokOptionsSchema.optional(),
  bluesky: BlueskyOptionsSchema.optional(),
  threads: ThreadsOptionsSchema.optional(),
  linkedin: LinkedInOptionsSchema.optional(),
  pinterest: PinterestOptionsSchema.optional(),
  forem: ForemOptionsSchema.optional(),
});

export const PostSchema = z.object({
  imageFit: ImageFitSchema.optional(),
  content: ContentSchema,
  platforms: z.array(PlatformSchema),
  options: PostOptionsSchema.optional(),
});

export const RepostTargetSchema = z.object({
  postId: z.string().min(1),
  uri: z.string().optional(),
  cid: z.string().optional(),
});

export const RepostSchema = z.object({
  target: RepostTargetSchema,
  platforms: z.array(PlatformSchema),
  options: PostOptionsSchema.optional(),
});

// Quote and comment targets use the same platform identifiers as reposts. Bluesky
// needs the record uri/cid pair in addition to the public post id; other platforms
// use postId directly.
export const QuoteTargetSchema = RepostTargetSchema;
export const CommentTargetSchema = RepostTargetSchema;

export const CommentSchema = z.object({
  text: z.string().min(1),
  target: CommentTargetSchema,
  platforms: z.array(PlatformSchema),
  options: PostOptionsSchema.optional(),
});

export const QuoteSchema = z
  .object({
    content: ContentSchema,
    target: QuoteTargetSchema.optional(),
    targets: z.partialRecord(PlatformSchema, QuoteTargetSchema).optional(),
    platforms: z.array(PlatformSchema),
    options: PostOptionsSchema.optional(),
  })
  .refine((data) => data.target || (data.targets && Object.keys(data.targets).length > 0), {
    message: "Either target or targets is required",
  });

export type Platform = z.infer<typeof PlatformSchema>;
export type Image = z.infer<typeof ImageSchema>;
export type Video = z.infer<typeof VideoSchema>;
export type DocumentMedia = z.infer<typeof DocumentSchema>;
export type Media = z.infer<typeof MediaSchema>;
export type CommonOptions = z.infer<typeof CommonOptionsSchema>;
export type XCredentials = z.infer<typeof XCredentialsSchema>;
export type XOptions = z.infer<typeof XOptionsSchema>;
export type TelegramOptions = z.infer<typeof TelegramOptionsSchema>;
export type YouTubeOptions = z.infer<typeof YouTubeOptionsSchema>;
export type FacebookOptions = z.infer<typeof FacebookOptionsSchema>;
export type InstagramOptions = z.infer<typeof InstagramOptionsSchema>;
export type TikTokOptions = z.infer<typeof TikTokOptionsSchema>;
export type TikTokPrivacyLevel = z.infer<typeof TikTokPrivacyLevelSchema>;
export type BlueskyOAuthCredentials = z.infer<typeof BlueskyOAuthCredentialsSchema>;
export type BlueskyAppPasswordCredentials = z.infer<typeof BlueskyAppPasswordCredentialsSchema>;
export type BlueskyCredentials = z.infer<typeof BlueskyCredentialsSchema>;
export type BlueskyPostRef = z.infer<typeof BlueskyPostRefSchema>;
export type BlueskyReplyRef = z.infer<typeof BlueskyReplyRefSchema>;
export type BlueskyOptions = z.infer<typeof BlueskyOptionsSchema>;
export type ThreadsOptions = z.infer<typeof ThreadsOptionsSchema>;
export type LinkedInOptions = z.infer<typeof LinkedInOptionsSchema>;
export type PinterestOptions = z.infer<typeof PinterestOptionsSchema>;
export type ForemOptions = z.infer<typeof ForemOptionsSchema>;
export type Content = z.infer<typeof ContentSchema>;
export type PostOptions = z.infer<typeof PostOptionsSchema>;
export type Post = z.infer<typeof PostSchema>;
export type RepostTarget = z.infer<typeof RepostTargetSchema>;
export type Repost = z.infer<typeof RepostSchema>;
export type QuoteTarget = z.infer<typeof QuoteTargetSchema>;
export type CommentTarget = z.infer<typeof CommentTargetSchema>;
export type Comment = z.infer<typeof CommentSchema>;
export type QuoteTargets = Partial<Record<Platform, QuoteTarget>>;
export type Quote = z.infer<typeof QuoteSchema>;

// Internal types for publishers that require credentials
/**
 * One billable X API request, reported after X answers. `accepted` means X returned
 * a success status, `rejected` an error status, and `unknown` that no response arrived.
 * `resources` is the number of objects returned by a read.
 */
export interface XApiRequest {
  endpoint: "post_create" | "repost" | "user_lookup" | "analytics_read";
  outcome: "accepted" | "rejected" | "unknown";
  hasUrl?: boolean;
  resources?: number;
}
export type XOptionsWithCredentials = XOptions & {
  credentials: NonNullable<XOptions["credentials"]>;
  /** Internal observation at the API request boundary. It never affects the request. */
  onApiRequest?: (request: XApiRequest) => Promise<void> | void;
  /**
   * Internal: called right before each analytics read request with the post ids
   * it would read, and returns the ids that may be read. The others are not
   * requested and come back `pending`. Lets a caller apply a read budget to the
   * moment each request is sent.
   */
  beforeAnalyticsRead?: (postIds: string[]) => Promise<string[]> | string[];
};
export type TelegramOptionsWithCredentials = TelegramOptions & {
  credentials: NonNullable<TelegramOptions["credentials"]>;
};
export type YouTubeOptionsWithCredentials = YouTubeOptions & {
  credentials: NonNullable<YouTubeOptions["credentials"]>;
};
export type FacebookOptionsWithCredentials = FacebookOptions & {
  credentials: NonNullable<FacebookOptions["credentials"]>;
};
export type InstagramOptionsWithCredentials = InstagramOptions & {
  credentials: NonNullable<InstagramOptions["credentials"]>;
};
export type TikTokOptionsWithCredentials = TikTokOptions & {
  credentials: NonNullable<TikTokOptions["credentials"]>;
  /** Runtime-only request gate, called before every video/photo initialization, including session restarts. */
  beforeUploadInit?: () => Promise<void>;
};
export type BlueskyOptionsWithCredentials = BlueskyOptions & {
  credentials: NonNullable<BlueskyOptions["credentials"]>;
};
export type ThreadsOptionsWithCredentials = ThreadsOptions & {
  credentials: NonNullable<ThreadsOptions["credentials"]>;
  /** Runtime-only continuation. HTTP input cannot supply provider container IDs. */
  videoProcessing?: { resume?: ThreadsVideoProcessing };
};
export type LinkedInOptionsWithCredentials = LinkedInOptions & {
  credentials: NonNullable<LinkedInOptions["credentials"]>;
};
export type PinterestOptionsWithCredentials = PinterestOptions & {
  credentials: NonNullable<PinterestOptions["credentials"]>;
};
export type ForemOptionsWithCredentials = ForemOptions & { credentials: NonNullable<ForemOptions["credentials"]> };

export type PostOptionsWithCredentials = PostOptions & {
  x?: XOptionsWithCredentials;
  telegram?: TelegramOptionsWithCredentials;
  youtube?: YouTubeOptionsWithCredentials;
  facebook?: FacebookOptionsWithCredentials;
  instagram?: InstagramOptionsWithCredentials;
  tiktok?: TikTokOptionsWithCredentials;
  bluesky?: BlueskyOptionsWithCredentials;
  threads?: ThreadsOptionsWithCredentials;
  linkedin?: LinkedInOptionsWithCredentials;
  pinterest?: PinterestOptionsWithCredentials;
  forem?: ForemOptionsWithCredentials;
};
