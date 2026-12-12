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
  "peertube",
  "steem",
  "vimeo",
  "threads",
  "linkedin",
  "pinterest",
  "discord",
  "github",
  "farcaster",
  "matrix",
  "nostr",
  "discourse",
  "hive",
  "lemmy",
  "mastodon",
  "misskey",
  "forem",
  "wordpress",
]);

const BaseImageSchema = z.object({
  type: z.literal("image"),
  contentType: z.string().optional(),
  path: z.string().optional(),
  url: z.url().optional(),
  size: z.number().int().nonnegative().optional(),
  caption: z.string().optional(),
});

export const ImageSchema = BaseImageSchema.refine((data) => data.path || data.url, {
  message: "Either path or url must be provided",
});

const BaseVideoSchema = z.object({
  type: z.literal("video"),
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

export const MediaSchema = z.discriminatedUnion("type", [ImageSchema, VideoSchema]);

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

export const PeerTubeOptionsSchema = z.strictObject({
  title: z.string().optional(),
  description: z.string().optional(),
  privacyStatus: z.enum(["public", "private", "unlisted"]).optional(),
  credentials: z
    .object({
      instanceUrl: z.url(),
      accessToken: z.string().min(1),
      channelId: z.number().int().positive(),
      channelName: z.string().min(1).max(120),
      accountId: z.number().int().positive().optional(),
    })
    .optional(),
});

export const SteemOptionsSchema = z.strictObject({
  title: z.string().optional(),
  tags: z.array(z.string()).optional(),
  credentials: z
    .strictObject({
      username: z.string().min(3).max(16),
      postingKey: z.string().min(1),
    })
    .optional(),
});

export const VimeoOptionsSchema = z.strictObject({
  title: z.string().optional(),
  description: z.string().optional(),
  privacyStatus: z.enum(["public", "private", "unlisted"]).optional(),
  credentials: z.object({ accessToken: z.string().min(1) }).optional(),
});

export const XOptionsSchema = z.object({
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
  placement: StoryPlacementSchema.optional(),
  publishAt: z.string().optional(),
  credentials: z
    .object({
      pageAccessToken: z.string(),
      pageId: z.string(),
    })
    .optional(),
});

export const InstagramOptionsSchema = z.object({
  placement: StoryPlacementSchema.optional(),
  paidPartnership: z.boolean().optional(),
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
  visibility: z.enum(["PUBLIC", "CONNECTIONS"]).optional(),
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
export const DiscordOptionsSchema = z.strictObject({
  credentials: z.object({ botToken: z.string().min(1), channelId: z.string().regex(/^\d{15,20}$/u) }).optional(),
});

export const GitHubOptionsSchema = z.strictObject({
  title: z.string().min(1).optional(),
  credentials: z
    .object({
      accessToken: z.string().min(1),
      repository: z.string().min(1),
      category: z.string().min(1),
      repositoryId: z.string().optional(),
      categoryId: z.string().optional(),
      actorId: z.string().optional(),
    })
    .optional(),
});
export const FarcasterOptionsSchema = z.strictObject({
  replyToId: z
    .string()
    .regex(/^0x[\da-f]{40}$/iu)
    .optional(),
  credentials: z
    .object({
      instanceUrl: z.url(),
      fid: z.string().regex(/^[1-9]\d{0,14}$/u),
      accessToken: z.string().regex(/^ed25519:[\da-f]{64}$/iu),
    })
    .optional(),
});
export const NostrOptionsSchema = z.strictObject({
  replyToId: z
    .string()
    .regex(/^[0-9a-f]{64}$/u)
    .optional(),
  credentials: z
    .strictObject({
      accessToken: z.string().regex(/^nsec1[0-9a-z]{58}$/u),
      relays: z.array(z.string().max(512)).min(1).max(3),
      publicKey: z
        .string()
        .regex(/^[0-9a-f]{64}$/u)
        .optional(),
    })
    .optional(),
});

export const MatrixOptionsSchema = z.strictObject({
  credentials: z
    .object({
      accessToken: z.string().min(1),
      instanceUrl: z.url(),
      roomId: z.string().min(1),
      userId: z.string().optional(),
    })
    .optional(),
});
export const LemmyOptionsSchema = z.strictObject({
  title: z.string().optional(),
  link: z.url().optional(),
  altText: z.string().optional(),
  sensitive: z.boolean().optional(),
  credentials: z
    .object({
      instanceUrl: z.url().max(512),
      community: z.string().min(1).max(320),
      accessToken: z.string().min(1),
      personId: z.number().int().positive().optional(),
      communityId: z.number().int().positive().optional(),
      apiVersion: z.enum(["v3", "v4"]).optional(),
    })
    .optional(),
});

export const HiveOptionsSchema = z.strictObject({
  title: z.string().optional(),
  tags: z.array(z.string()).optional(),
  credentials: z
    .strictObject({
      username: z.string().min(3).max(16),
      postingKey: z.string().min(1),
    })
    .optional(),
});

export const DiscourseOptionsSchema = z.strictObject({
  title: z.string().trim().min(1).optional(),
  credentials: z
    .object({
      instanceUrl: z.url(),
      username: z.string().min(1),
      apiKey: z.string().min(1),
      categoryId: z.number().int().positive(),
    })
    .optional(),
});

export const MisskeyOptionsSchema = z.strictObject({
  replyToId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/u)
    .optional(),
  visibility: z.enum(["public", "home", "followers"]).optional(),
  spoilerText: z.string().max(100).optional(),
  sensitive: z.boolean().optional(),
  localOnly: z.boolean().optional(),
  credentials: z.object({ instanceUrl: z.url(), accessToken: z.string().min(1) }).optional(),
});

export const MastodonOptionsSchema = z.strictObject({
  replyToId: z
    .string()
    .regex(/^\d{1,32}$/u)
    .optional(),
  visibility: z.enum(["public", "unlisted", "private"]).optional(),
  spoilerText: z.string().optional(),
  sensitive: z.boolean().optional(),
  credentials: z.object({ instanceUrl: z.url(), accessToken: z.string().min(1) }).optional(),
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

export const WordPressOptionsSchema = z.strictObject({
  title: z.string().optional(),
  tags: z.array(z.string()).optional(),
  credentials: z.object({ siteId: z.string().regex(/^[1-9]\d{0,18}$/u), accessToken: z.string().min(1) }).optional(),
});

export const ContentSchema = z.object({
  text: z.string().optional(),
  media: z.array(MediaSchema).optional(),
});

export const PostOptionsSchema = z.object({
  common: CommonOptionsSchema.optional(),
  peertube: PeerTubeOptionsSchema.optional(),
  steem: SteemOptionsSchema.optional(),
  vimeo: VimeoOptionsSchema.optional(),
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
  discord: DiscordOptionsSchema.optional(),
  github: GitHubOptionsSchema.optional(),
  farcaster: FarcasterOptionsSchema.optional(),
  matrix: MatrixOptionsSchema.optional(),
  nostr: NostrOptionsSchema.optional(),
  discourse: DiscourseOptionsSchema.optional(),
  hive: HiveOptionsSchema.optional(),
  lemmy: LemmyOptionsSchema.optional(),
  mastodon: MastodonOptionsSchema.optional(),
  misskey: MisskeyOptionsSchema.optional(),
  forem: ForemOptionsSchema.optional(),
  wordpress: WordPressOptionsSchema.optional(),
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

// Quote targets use the same platform identifiers as reposts. Bluesky needs
// the record uri/cid pair in addition to the public post id; other platforms
// use postId directly.
export const QuoteTargetSchema = RepostTargetSchema;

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
export type Media = z.infer<typeof MediaSchema>;
export type CommonOptions = z.infer<typeof CommonOptionsSchema>;
export type XCredentials = z.infer<typeof XCredentialsSchema>;
export type PeerTubeOptions = z.infer<typeof PeerTubeOptionsSchema>;
export type SteemOptions = z.infer<typeof SteemOptionsSchema>;
export type VimeoOptions = z.infer<typeof VimeoOptionsSchema>;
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
export type DiscordOptions = z.infer<typeof DiscordOptionsSchema>;
export type GitHubOptions = z.infer<typeof GitHubOptionsSchema>;
export type FarcasterOptions = z.infer<typeof FarcasterOptionsSchema>;
export type MatrixOptions = z.infer<typeof MatrixOptionsSchema>;
export type NostrOptions = z.infer<typeof NostrOptionsSchema>;
export type DiscourseOptions = z.infer<typeof DiscourseOptionsSchema>;
export type HiveOptions = z.infer<typeof HiveOptionsSchema>;
export type LemmyOptions = z.infer<typeof LemmyOptionsSchema>;
export type MastodonOptions = z.infer<typeof MastodonOptionsSchema>;
export type MisskeyOptions = z.infer<typeof MisskeyOptionsSchema>;
export type ForemOptions = z.infer<typeof ForemOptionsSchema>;
export type WordPressOptions = z.infer<typeof WordPressOptionsSchema>;
export type Content = z.infer<typeof ContentSchema>;
export type PostOptions = z.infer<typeof PostOptionsSchema>;
export type Post = z.infer<typeof PostSchema>;
export type RepostTarget = z.infer<typeof RepostTargetSchema>;
export type Repost = z.infer<typeof RepostSchema>;
export type QuoteTarget = z.infer<typeof QuoteTargetSchema>;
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
export type DiscordOptionsWithCredentials = DiscordOptions & {
  credentials: NonNullable<DiscordOptions["credentials"]>;
};
export type GitHubOptionsWithCredentials = GitHubOptions & {
  credentials: NonNullable<GitHubOptions["credentials"]>;
};
export type FarcasterOptionsWithCredentials = FarcasterOptions & {
  credentials: NonNullable<FarcasterOptions["credentials"]>;
};
export type MatrixOptionsWithCredentials = MatrixOptions & {
  credentials: NonNullable<MatrixOptions["credentials"]>;
};
export type NostrOptionsWithCredentials = NostrOptions & {
  credentials: NonNullable<NostrOptions["credentials"]>;
};
export type LemmyOptionsWithCredentials = LemmyOptions & {
  credentials: NonNullable<LemmyOptions["credentials"]>;
};
export type HiveOptionsWithCredentials = HiveOptions & { credentials: NonNullable<HiveOptions["credentials"]> };
export type DiscourseOptionsWithCredentials = DiscourseOptions & {
  credentials: NonNullable<DiscourseOptions["credentials"]>;
};
export type MastodonOptionsWithCredentials = MastodonOptions & {
  credentials: NonNullable<MastodonOptions["credentials"]>;
};
export type MisskeyOptionsWithCredentials = MisskeyOptions & {
  credentials: NonNullable<MisskeyOptions["credentials"]>;
};
export type ForemOptionsWithCredentials = ForemOptions & { credentials: NonNullable<ForemOptions["credentials"]> };
export type WordPressOptionsWithCredentials = WordPressOptions & {
  credentials: NonNullable<WordPressOptions["credentials"]>;
};

export type PostOptionsWithCredentials = PostOptions & {
  peertube?: PeerTubeOptions & { credentials: NonNullable<PeerTubeOptions["credentials"]> };
  steem?: SteemOptions & { credentials: NonNullable<SteemOptions["credentials"]> };
  vimeo?: VimeoOptions & { credentials: NonNullable<VimeoOptions["credentials"]> };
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
  discord?: DiscordOptionsWithCredentials;
  github?: GitHubOptionsWithCredentials;
  farcaster?: FarcasterOptionsWithCredentials;
  matrix?: MatrixOptionsWithCredentials;
  nostr?: NostrOptionsWithCredentials;
  discourse?: DiscourseOptionsWithCredentials;
  hive?: HiveOptionsWithCredentials;
  lemmy?: LemmyOptionsWithCredentials;
  mastodon?: MastodonOptionsWithCredentials;
  misskey?: MisskeyOptionsWithCredentials;
  forem?: ForemOptionsWithCredentials;
  wordpress?: WordPressOptionsWithCredentials;
};
