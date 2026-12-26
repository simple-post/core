import type { LinkUtm } from "@/lib/link-utm/schema";
import type { StoredRepeatRule } from "@/lib/posting/repeat-dates";

import type { Prisma } from "@prisma/client";
import type {
  PlacementResult,
  AccountOptionsMap,
  AccountOverridesMap,
  MediaFile,
  ThreadSegment,
  ReplyVerificationResult,
  ThreadSegmentResult,
  TikTokOptions,
} from "@simple-post/sdk";

// Shared with @simple-post/server via @simple-post/sdk
export type {
  MediaFile,
  AccountContentOverride,
  AccountOverridesMap,
  AccountOptionsMap,
  ThreadSegment,
  ThreadSegmentResult,
} from "@simple-post/sdk";

export type PostingMode = "now" | "schedule" | "draft";
export type PostStatus = "draft" | "scheduled" | "pending" | "published" | "failed";
export type RepostStatus = "not_applicable" | "scheduled" | "pending" | "completed" | "failed";
export type FirstCommentStatus = "not_applicable" | "scheduled" | "pending" | "completed" | "failed";
export type ConnectedAccountCredentialState =
  | "healthy"
  | "non_expiring"
  | "refreshing_soon"
  | "refresh_unavailable"
  | "reauth_required"
  | "unknown";

export interface ConnectedAccountCredentialStatus {
  state: ConnectedAccountCredentialState;
  severity: "ok" | "warning" | "error";
  label: string;
  message: string;
  action: "none" | "refresh" | "reconnect";
  canRefresh: boolean;
  expiresAt: string | null;
  refreshTokenExpiresAt: string | null;
  lastRefreshAttemptAt: string | null;
  lastRefreshError: string | null;
  affectedQueuedPosts?: number;
}

export interface AccountPlatformOptions {
  x?: {
    replyToId?: string;
  };
  youtube?: {
    title?: string;
    description?: string;
    tags?: string[];
    categoryId?: string;
    playlistId?: string;
    thumbnailUrl?: string;
    selfDeclaredMadeForKids?: boolean;
    privacyStatus?: "public" | "private" | "unlisted";
    publishAt?: string;
  };
  tiktok?: Omit<TikTokOptions, "credentials">;
  facebook?: {
    publishAt?: string;
  };
  instagram?: Record<string, never>;
  telegram?: {
    parseMode?: "HTML" | "Markdown" | "MarkdownV2";
  };
  bluesky?: Record<string, never>;
  threads?: Record<string, never>;
  linkedin?: {
    visibility?: "PUBLIC" | "CONNECTIONS";
    title?: string;
  };
  pinterest?: {
    boardId?: string;
    title?: string;
    description?: string;
    link?: string;
    altText?: string;
  };
  forem?: {
    title?: string;
    published?: boolean;
    tags?: string[];
    series?: string | null;
    canonicalUrl?: string | null;
    description?: string;
    organizationId?: number | null;
  };
}

export interface SocialPost {
  /** Live checkpoint state included when fetching a single failed post. */
  needsReconciliation?: boolean;
  workspaceReviewId?: string;
  id: string;
  updatedAt?: Date;
  message: string;
  accountIds: string[];
  media: MediaFile[];
  scheduledFor: Date | null;
  status: PostStatus;
  errorMessage?: string | null;
  errorDetails?: Record<string, unknown> | null;
  createdAt: Date;
  publishedAt?: Date | null;
  accountOptions?: AccountOptionsMap;
  accountOverrides?: AccountOverridesMap;
  repostEnabled?: boolean;
  repostDelayHours?: number;
  repostDueAt?: Date | null;
  repostStatus?: RepostStatus;
  repostedAt?: Date | null;
  repostResults?: AccountResultsMap | null;
  repostErrorMessage?: string | null;
  repostErrorDetails?: Record<string, unknown> | null;
  firstCommentEnabled?: boolean;
  firstCommentText?: string | null;
  firstCommentDelayMinutes?: number;
  firstCommentDueAt?: Date | null;
  firstCommentStatus?: FirstCommentStatus;
  firstCommentedAt?: Date | null;
  firstCommentResults?: AccountResultsMap | null;
  firstCommentErrorMessage?: string | null;
  firstCommentErrorDetails?: Record<string, unknown> | null;
  thread?: ThreadSegment[];
  threadResults?: Record<string, ThreadSegmentResult[]> | null;
  accountResults?: AccountResultsMap | null;
  repeatRule?: StoredRepeatRule | null;
  quotePostId?: string | null;
  idempotencyKey?: string | null;
  /** Optional post category (BIGBANG). Omitted when the post has none. */
  categoryId?: string | null;
  category?: PostCategoryRef | null;
  /** Per-account publish times of a staggered post (BIGBANG). Omitted when not staggered. */
  accountSchedules?: AccountSchedule[];
  /** Campaign parameters applied to links in this post. Absent when campaign links are off. */
  utm?: LinkUtm | null;
  /** Destination platforms, including YouTube. Set only for apps other than the web app. */
  platforms?: string[];
  /** Cross-account metric totals for published posts (lists only). */
  analytics?: PostAnalyticsBadge | null;
}

export interface PostCategoryRef {
  paused?: boolean;
  id: string;
  name: string;
  color: string;
}

export interface AccountSchedule {
  accountId: string;
  scheduledFor: Date;
}

export interface PostAnalyticsBadge {
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  engagements: number | null;
  updatedAt: string | null;
  hasData: boolean;
}

// Outcome of publishing to a single connected account, persisted on the post
// so that retries of partially failed posts can skip accounts that already
// published successfully.
export interface AccountPublishResult extends ReplyVerificationResult {
  accountId: string;
  platform: string;
  success: boolean;
  postId?: string;
  postUrl?: string;
  error?: string;
  message?: string;
  completedAt: string;
  placementResults?: PlacementResult[];
  platformData?: Record<string, unknown>;
}

export type AccountResultsMap = Record<string, AccountPublishResult>;

// Legacy shape kept for backward compatibility.
export interface PlatformOptions {
  x?: {
    replyToId?: string;
  };
  youtube?: {
    title?: string;
    description?: string;
    tags?: string[];
    categoryId?: string;
    playlistId?: string;
    thumbnailUrl?: string;
    selfDeclaredMadeForKids?: boolean;
    privacyStatus?: "public" | "private" | "unlisted";
    publishAt?: string;
  };
  tiktok?: Omit<TikTokOptions, "credentials">;
  facebook?: {
    publishAt?: string;
  };
  instagram?: Record<string, never>;
  telegram?: {
    parseMode?: "HTML" | "Markdown" | "MarkdownV2";
  };
  bluesky?: Record<string, never>;
  threads?: Record<string, never>;
  linkedin?: {
    visibility?: "PUBLIC" | "CONNECTIONS";
    title?: string;
  };
  pinterest?: {
    boardId?: string;
    title?: string;
    description?: string;
    link?: string;
    altText?: string;
  };
  forem?: {
    title?: string;
    published?: boolean;
    tags?: string[];
    series?: string | null;
    canonicalUrl?: string | null;
    description?: string;
    organizationId?: number | null;
  };
}

export interface ConnectedAccount {
  outboundMentionsEnabled?: boolean;
  canLookupXUsers?: boolean;
  canSearchMentionFollowers?: boolean;
  canSearchFacebookPages?: boolean;
  canLookupInstagramHandles?: boolean;
  id: string;
  userId: string;
  platform: string;
  platformAccountId: string;
  accessToken: string;
  refreshToken: string | null;
  tokenMetadata?: Prisma.JsonValue | null;
  previewOnly?: boolean;
  instagramViaFacebook?: boolean;
  credentialRefreshRetryAt?: Date | null;
  credentialRefreshBlockedAt?: Date | null;
  tokenType: string | null;
  expiresAt: Date | null;
  scope: string | null;
  username: string | null;
  displayName: string | null;
  email: string | null;
  profilePicture: string | null;
  createdAt: Date;
  updatedAt: Date;
  credentialStatus?: ConnectedAccountCredentialStatus;
  nativeTrackingPolicy?: {
    automaticHours: number | null;
    linkedinEnabled: boolean;
    manualAvailableAt: string | null;
  };
  nativeTrackingEnabled?: boolean;
  nativeTrackingError?: string;
}
