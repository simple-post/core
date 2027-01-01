import { randomUUID } from "node:crypto";

import {
  buildReplyOverlay,
  comment as sdkComment,
  extractChainStep,
  getThreadsVideoProcessing,
  hasFirstCommentPermission,
  isFirstCommentCapablePlatform,
  isRepostCapablePlatform,
  isThreadCapable,
  MediaResolver,
  PostErrorType,
  post as sdkPost,
  quote as sdkQuote,
  repost as sdkRepost,
} from "@simple-post/sdk";
import { generatePostUrl, mapPlatformName } from "@simple-post/sdk/platform-names";

import { recordFunnelEvent } from "@/lib/analytics/events";
import { publishReasonCode } from "@/lib/analytics/publish-reasons";
import { meterXRequests } from "@/lib/analytics/x-requests";
import { env } from "@/lib/env";
import { postingLogger, serializeError, redact } from "@/lib/logger";
import {
  acquireConnectedAccountCredentialLock,
  CONNECTED_ACCOUNT_CREDENTIAL_TRANSACTION_OPTIONS,
} from "@/lib/oauth/connected-account-lock";
import { POST_CREDENTIAL_MIN_VALIDITY_MS, refreshConnectedAccountIfNeeded } from "@/lib/oauth/credential-health";
import { withAccountPublishSpan, withPostingBatch } from "@/lib/observability/telemetry";
import { getPlatformAccountHandle } from "@/lib/posting/account-identity";
import { recordRevokedMetaSession } from "@/lib/posting/credential-rejection";
import { publishFingerprint, runDurablePublish } from "@/lib/posting/durable-publish";
import { isMetaMediaRetry } from "@/lib/posting/meta-media-retry";
import { pauseTikTokUploads, resumeTikTokUploads, pausedTikTokResults } from "@/lib/posting/tiktok-pause";
import { reserveTikTokUploadInit } from "@/lib/posting/tiktok-rate-limit";
import { tikTokCapCode } from "@/lib/posting/tiktok-recovery";
import { prisma } from "@/lib/prisma";
import {
  decryptConnectedAccountSecrets,
  encryptConnectedAccountSecrets,
} from "@/lib/security/connected-account-secrets";
import { sanitizeForJson } from "@/lib/utils/errors";
import type { AccountOptionsMap, AccountOverridesMap, AccountResultsMap, ConnectedAccount, MediaFile } from "@/types";

import { reloadAccountSecrets, withAccountLock } from "./account-lock";
import { buildPostOptions } from "./credentials";

import type {
  CommentTarget,
  PlacementResult,
  Post,
  PostOptionsWithCredentials,
  Media,
  QuoteTarget,
  RepostTarget,
  ThreadChainState,
  ThreadSegment,
  ReplyVerificationResult,
  ThreadSegmentResult,
  ThreadsVideoProcessing,
} from "@simple-post/sdk";
import type { Logger } from "pino";

export interface PostingResult extends ReplyVerificationResult {
  accountId: string;
  platform: string;
  success: boolean;
  error?: string;
  postUrl?: string;
  postId?: string;
  message?: string;
  details?: unknown;
  threadResults?: ThreadSegmentResult[];
  placementResults?: PlacementResult[];
  platformData?: Record<string, unknown>;
  extraData?: {
    refreshedCredentials?: {
      accessToken?: string;
      refreshToken?: string;
      expiresAt?: number;
    };
  };
}

export type PostingResultCallback = (result: PostingResult) => void;

export interface PostingObservabilityContext {
  content?: string;
  postId?: string;
  source?: "api" | "mcp" | "scheduler";
  scheduledFor?: string;
  userEmail?: string;
  userName?: string;
}

function contentLogContext(message: string | undefined): { contentLength?: number; contentPreview?: string } {
  if (message === undefined) return {};
  const normalizedContent = message.replaceAll(/\s+/g, " ").trim();
  const contentPreview = normalizedContent.length <= 280 ? normalizedContent : `${normalizedContent.slice(0, 277)}...`;
  return { contentLength: message.length, contentPreview };
}

function resultAccountHandle(result: PostingResult, account: ConnectedAccount | undefined): string | undefined {
  if (result.details && typeof result.details === "object" && "accountHandle" in result.details) {
    const handle = (result.details as { accountHandle?: unknown }).accountHandle;
    if (typeof handle === "string" && handle.length > 0) return handle;
  }
  return account ? getPlatformAccountHandle(account.platform, account.username) : undefined;
}

export interface AccountRepostTarget extends RepostTarget {
  accountId: string;
  postUrl?: string;
}

export interface AccountQuoteTarget extends QuoteTarget {
  accountId: string;
  postUrl?: string;
}

export interface AccountCommentTarget extends CommentTarget {
  accountId: string;
  postUrl?: string;
}

function mergeReplyOverlay(
  options: ReturnType<typeof buildPostOptions>,
  overlay: ReturnType<typeof buildReplyOverlay>,
) {
  if (!overlay) return options;
  const existing = (options as Record<string, Record<string, unknown> | undefined>)[overlay.platform] ?? {};
  return {
    ...options,
    [overlay.platform]: { ...existing, ...overlay.options },
  };
}

export async function persistRefreshedCredentials(
  account: ConnectedAccount,
  refreshedCredentials: NonNullable<NonNullable<PostingResult["extraData"]>["refreshedCredentials"]>,
  log: Logger,
) {
  try {
    const updatedAt = new Date();
    // Safety net: buildPostOptions no longer hands the SDK any refresh
    // material, so publishers should never report refreshed credentials. If
    // one ever does, take the same advisory lock as credential-health.ts so
    // this write cannot land between a locked refresh's read and write and
    // get that refresh's freshly rotated tokens discarded.
    const updated = await prisma.$transaction(async (tx) => {
      await acquireConnectedAccountCredentialLock(tx, account.id);
      return await tx.connectedAccount.updateMany({
        where: { id: account.id, updatedAt: account.updatedAt },
        data: {
          ...encryptConnectedAccountSecrets({
            accessToken: refreshedCredentials.accessToken || account.accessToken,
            refreshToken: refreshedCredentials.refreshToken ?? account.refreshToken,
          }),
          credentialRefreshBlockedAt: null,
          credentialRefreshRetryAt: null,
          expiresAt: refreshedCredentials.expiresAt
            ? new Date(refreshedCredentials.expiresAt * 1000)
            : account.expiresAt,
          updatedAt,
        },
      });
    }, CONNECTED_ACCOUNT_CREDENTIAL_TRANSACTION_OPTIONS);
    if (updated.count !== 1) {
      log.warn(
        { accountId: account.id, platform: account.platform },
        "Discarded refreshed credentials because the account changed concurrently",
      );
      return;
    }
    account.updatedAt = updatedAt;
    log.info({ accountId: account.id, platform: account.platform }, "Updated credentials from refresh");
  } catch (updateError) {
    log.warn({ err: serializeError(updateError), accountId: account.id }, "Failed to update credentials");
  }
}

function applyRefreshedCredentialsToAccount(
  account: ConnectedAccount,
  refreshedCredentials: NonNullable<NonNullable<PostingResult["extraData"]>["refreshedCredentials"]>,
) {
  if (refreshedCredentials.accessToken) {
    account.accessToken = refreshedCredentials.accessToken;
  }
  if (refreshedCredentials.refreshToken !== undefined) {
    account.refreshToken = refreshedCredentials.refreshToken;
  }
  if (refreshedCredentials.expiresAt) {
    account.expiresAt = new Date(refreshedCredentials.expiresAt * 1000);
  }
}

/**
 * Posts a single segment (root or thread reply) to one platform. Handles
 * credential refresh persistence and logging.
 */
async function postSingleSegment(
  message: string,
  preparedMedia: Media[],
  account: ConnectedAccount,
  accountOptions: AccountOptionsMap | undefined,
  replyOverlay: ReturnType<typeof buildReplyOverlay>,
  log: Logger,
  quoteTarget?: AccountQuoteTarget,
  tiktokRetryApproved = false,
  measurementUserId?: string,
  threadsResume?: ThreadsVideoProcessing,
): Promise<PostingResult> {
  const startTime = Date.now();
  try {
    const platform = mapPlatformName(account.platform);
    if (platform === "tiktok") {
      const paused = await pausedTikTokResults([account.id], tiktokRetryApproved);
      if (paused.length > 0) return paused[0];
    }
    const baseOptions = buildPostOptions(account, accountOptions);
    const options = mergeReplyOverlay(baseOptions, replyOverlay) as PostOptionsWithCredentials;
    if (platform === "tiktok" && options.tiktok) {
      options.tiktok.beforeUploadInit = () => reserveTikTokUploadInit(account.id, tiktokRetryApproved);
    }
    if (platform === "threads" && options.threads && preparedMedia.some((item) => item.type === "video")) {
      options.threads.videoProcessing = { resume: threadsResume };
    }
    if (platform === "x" && measurementUserId) meterXRequests(options, measurementUserId);
    const postData: Post = {
      content: {
        text: message,
        // Keep caption-derived titles implicit so SDK validation and publishing
        // apply the same platform defaults as preflight validation.
        media: preparedMedia.length > 0 ? platformMedia(platform, preparedMedia) : undefined,
      },
      platforms: [platform],
      options,
    };

    const sanitizedPostData = {
      content: {
        text: postData.content.text,
        media: postData.content.media?.map((m) => {
          if (m.type === "video") {
            return {
              type: m.type,
              url: m.url,
              title: m.title,
              description: m.description,
              thumbnailUrl: m.thumbnailUrl,
            };
          }
          if (m.type === "document") {
            return { type: m.type, url: m.url, title: m.title, filename: m.filename };
          }
          return { type: m.type, url: m.url, caption: m.caption };
        }),
      },
      platforms: postData.platforms,
      options: options ? redact(options as Record<string, unknown>) : undefined,
    };
    log.debug(
      { postData: sanitizedPostData, hasReplyOverlay: !!replyOverlay, hasQuoteTarget: !!quoteTarget },
      quoteTarget ? "SDK quote() call data" : "SDK post() call data",
    );

    const results = quoteTarget ? await sdkQuote({ ...postData, target: quoteTarget }) : await sdkPost(postData);
    const result = results.get(platform);

    if (result?.extraData?.refreshedCredentials) {
      applyRefreshedCredentialsToAccount(account, result.extraData.refreshedCredentials);
      await persistRefreshedCredentials(account, result.extraData.refreshedCredentials, log);
    }

    if (result?.error === PostErrorType.NO_ERROR && result?.id) {
      if (platform === "tiktok") await resumeTikTokUploads(account.id, new Date(startTime));
      // Prefer the canonical URL returned by the publisher (Instagram and
      // Threads provide a permalink that we can't construct from the id
      // alone). Fall back to building the URL from the post id otherwise.
      const postUrl =
        result.url ??
        (result.replyVerification ||
        ((platform === "facebook" || platform === "instagram") && options[platform]?.placement === "story")
          ? undefined
          : generatePostUrl(platform, result.id, {
              username: account.username ?? undefined,
              platformAccountId: account.platformAccountId ?? undefined,
              mediaType: preparedMedia[0]?.type,
              publishMode: options?.tiktok?.publishMode,
            }));
      const durationMs = Date.now() - startTime;
      log.info(
        {
          platformPostId: result.id,
          postUrl: postUrl || null,
          durationMs,
          credentialsRefreshed: !!result.extraData?.refreshedCredentials,
        },
        "Segment post successful",
      );
      return {
        accountId: account.id,
        platform: account.platform,
        success: true,
        postUrl,
        parentPostId: result.parentPostId,
        replyVerification: result.replyVerification,
        postId: result.id,
        message: result.message,
        details: sanitizeForJson(result.details),
        platformData: result.extraData?.platformData,
        extraData: result.extraData,
      };
    }

    const detail = result?.details as
      | { localRateLimit?: boolean; localAccountPause?: boolean; code?: unknown; phase?: string }
      | undefined;
    const cap =
      platform === "tiktok" &&
      result?.error === PostErrorType.PUBLISH_REJECTED &&
      ["init", "creator_info"].includes(detail?.phase ?? "")
        ? tikTokCapCode(detail?.code)
        : undefined;
    if (cap) await pauseTikTokUploads(account.id, cap);
    const localRateLimit = result?.error === PostErrorType.RATE_LIMIT_ERROR && detail?.localRateLimit === true;
    const errorMsg = detail?.localAccountPause
      ? "TIKTOK_ACCOUNT_PAUSED"
      : localRateLimit || cap === "rate_limit_exceeded"
        ? "LOCAL_RATE_LIMIT"
        : result?.error || "Unknown error occurred";
    await recordRevokedMetaSession(account, result?.details).catch((error: unknown) => {
      log.warn({ err: serializeError(error) }, "Could not record revoked account session");
    });
    const errorMessage = result?.message || errorMsg;
    const durationMs = Date.now() - startTime;
    const waitingForThreads = platform === "threads" && Boolean(getThreadsVideoProcessing(result?.details));
    log[waitingForThreads ? "info" : "warn"](
      {
        error: errorMsg,
        errorMessage: result?.message,
        details: result?.details ? sanitizeForJson(result.details) : undefined,
        durationMs,
      },
      waitingForThreads ? "Waiting for Threads video processing" : "Segment post failed",
    );
    return {
      accountId: account.id,
      platform: account.platform,
      success: false,
      error: errorMsg,
      message: errorMessage,
      details: sanitizeForJson(result?.details),
      platformData: result?.extraData?.platformData,
      extraData: result?.extraData,
    };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : "Unknown error occurred";
    const durationMs = Date.now() - startTime;
    log.warn({ err: serializeError(error), durationMs }, "Exception while posting segment");
    return {
      accountId: account.id,
      platform: account.platform,
      success: false,
      error: errorMessage,
    };
  }
}

interface AccountSegment {
  message: string;
  mediaFiles: MediaFile[];
}

const QA_PUBLISH_FAILURE_MESSAGE = "SimplePost QA failure test.";

async function postSegmentsToAccount(
  segments: AccountSegment[],
  account: ConnectedAccount,
  resolver: MediaResolver,
  accountOptions?: AccountOptionsMap,
  quoteTarget?: AccountQuoteTarget,
  postId: string = randomUUID(),
  tiktokRetryApproved = false,
  previousPlacements?: PlacementResult[],
  measurementUserId?: string,
): Promise<PostingResult> {
  if (account.id === env.QA_PUBLISH_FAILURE_ACCOUNT_ID && segments[0]?.message === QA_PUBLISH_FAILURE_MESSAGE) {
    // Return a terminal result so the caller persists the failure and sends the normal webhook.
    return {
      accountId: account.id,
      platform: account.platform,
      success: false,
      error: "QA_PUBLISH_FAILURE",
      message: "Intentional test publish failure.",
    };
  }

  const log = postingLogger.child({
    fn: "postSegmentsToAccount",
    accountId: account.id,
    platform: account.platform,
    accountUsername: account.username || account.displayName || account.platformAccountId,
    accountHandle: getPlatformAccountHandle(account.platform, account.username),
    segmentCount: segments.length,
  });

  const platform = mapPlatformName(account.platform);
  const threadAware = isThreadCapable(platform);
  const effectiveSegments = threadAware ? segments : segments.slice(0, 1);
  const settings = accountOptions?.[account.id];
  const placement = settings?.placement;
  if ((placement === "story" || placement === "both") && quoteTarget) {
    return {
      accountId: account.id,
      platform: account.platform,
      success: false,
      error: "INVALID_CONTENT",
      message: "Stories cannot quote existing posts.",
    };
  }
  const placements: PlacementResult["placement"][] =
    placement === "both" ? ["post", "story"] : placement === "story" ? ["story"] : [];
  // Meta accounts do not support threads. Slot 0 is the regular post; slot 1 is always the Story.
  const jobs =
    placements.length > 0
      ? placements.map((placement) => ({
          segment: effectiveSegments[0],
          index: placement === "story" ? 1 : 0,
          placement,
        }))
      : effectiveSegments.map((segment, index) => ({ segment, index, placement: undefined }));

  if (!threadAware && segments.length > 1) {
    log.warn({ requestedSegments: segments.length }, "Platform does not support threads — only root will be posted");
  }

  const chain: ThreadChainState = {};
  const segmentResults: ThreadSegmentResult[] = [];
  const placementResults: PlacementResult[] = [];
  let firstPlacementFailure: PostingResult | undefined;
  let rootResult: PostingResult | undefined;

  // Hold the account lock for the whole thread so segments of concurrent
  // posts to the same account don't interleave and token refreshes (some
  // providers rotate refresh tokens) stay serialized. Credentials are
  // reloaded inside the lock to pick up tokens persisted by a publish this
  // one waited on.
  let credentialFailure: PostingResult | undefined;
  await withAccountLock(account.id, async () => {
    let freshAccount = await reloadAccountSecrets(account);
    const refreshResult = await refreshConnectedAccountIfNeeded(freshAccount, {
      minValidityMs: POST_CREDENTIAL_MIN_VALIDITY_MS,
      reason: "post",
    });
    if (refreshResult.error) {
      credentialFailure = {
        accountId: account.id,
        error: "CREDENTIALS_ERROR",
        message: refreshResult.error,
        platform: account.platform,
        success: false,
      };
      return;
    }
    freshAccount = refreshResult.account;

    for (const [jobIndex, { segment, index: i, placement }] of jobs.entries()) {
      const completed = previousPlacements?.find((result) => result.success && result.placement === placement);
      if (completed) {
        placementResults.push(completed);
        if (jobIndex === 0) rootResult = { accountId: account.id, platform: account.platform, ...completed };
        continue;
      }
      const options = placement
        ? { ...accountOptions, [account.id]: { ...placementSettings(settings, placement), placement } }
        : accountOptions;
      const media: Media[] = mapMediaFilesToSdk(segment.mediaFiles);
      // The resolver is shared across every account and segment of this
      // postToAccounts call: downloads/uploads are cached by source, so the
      // same media is fetched once no matter how many accounts post it.
      let preparedMedia: Media[] = [];

      const overlay = buildReplyOverlay(platform, chain);
      const segmentLog = log.child({ segmentIndex: i });
      const segmentResult = await runDurablePublish(
        {
          postId,
          accountId: account.id,
          platform,
          operation: "post",
          segment: i,
          fingerprint: publishFingerprint({
            segments: effectiveSegments
              .slice(0, i + 1)
              .map((entry) => ({ message: entry.message, media: mapMediaFilesToSdk(entry.mediaFiles) })),
            options: options?.[account.id],
            quoteTarget,
          }),
        },
        async (previousResult) => {
          return postSingleSegment(
            segment.message,
            preparedMedia,
            freshAccount,
            options,
            overlay,
            segmentLog,
            i === 0 ? quoteTarget : undefined,
            tiktokRetryApproved,
            measurementUserId,
            platform === "threads"
              ? getThreadsVideoProcessing((previousResult as { details?: unknown } | undefined)?.details)
              : undefined,
          );
        },
        async () => {
          preparedMedia = media.length > 0 ? await resolver.resolve(media, [platform]) : [];
        },
      );

      if (segmentResult.success) {
        const step = extractChainStep(platform, {
          id: segmentResult.postId,
          error: PostErrorType.NO_ERROR,
          extraData: segmentResult.extraData,
        });
        if (step) {
          if (step.postId) chain.parentPostId = step.postId;
          if (step.bskyRef) {
            chain.parentBskyRef = step.bskyRef;
            if (i === 0) chain.rootBskyRef = step.bskyRef;
          }
        }
      }

      segmentResults.push({
        index: i,
        success: segmentResult.success,
        parentPostId: segmentResult.parentPostId,
        replyVerification: segmentResult.replyVerification,
        postId: segmentResult.postId,
        postUrl: segmentResult.postUrl,
        error: segmentResult.error,
        message: segmentResult.message,
        details: segmentResult.details,
      });

      if (jobIndex === 0) rootResult = segmentResult;
      if (placement) {
        if (!segmentResult.success) firstPlacementFailure ??= segmentResult;
        const { success, postId, postUrl, error, message } = segmentResult;
        placementResults.push({ placement, success, postId, postUrl, error, message });
      } else if (!segmentResult.success) {
        break;
      }

      // Give the platform time to index the post before we reply to it.
      // Threads in particular needs ~2 seconds before a reply_to_id lookup succeeds.
      if (i < effectiveSegments.length - 1 && segmentResult.success) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
  }).catch((error: unknown) => {
    // Media preparation and credential loading happen outside the SDK's
    // error boundary. Keep their failure local to this account so the batch
    // waits for other publishers before cleaning up their shared media.
    const message = error instanceof Error ? error.message : "Failed to prepare this account for publishing";
    log.warn({ err: serializeError(error) }, "Account publishing interrupted");
    segmentResults.push({ index: segmentResults.length, success: false, error: "OTHER", message });
    if (!rootResult) {
      rootResult = { accountId: account.id, platform: account.platform, success: false, error: "OTHER", message };
    }
  });

  if (credentialFailure) {
    if (placements.length === 0) return credentialFailure;
    rootResult = credentialFailure;
  }

  if (placements.length > 0) {
    const base = rootResult ?? { accountId: account.id, platform: account.platform, success: false };
    const outcomes = placements.map(
      (placement) =>
        placementResults.find((entry) => entry.placement === placement) ??
        previousPlacements?.find((entry) => entry.placement === placement && entry.success) ?? {
          placement,
          success: false,
          error: base.error ?? "OTHER",
          message: base.message,
        },
    );
    const primary = outcomes[0];
    const failure = outcomes.find((entry) => !entry.success);
    return {
      ...base,
      success: !failure,
      postId: primary.postId,
      postUrl: primary.postUrl,
      error: failure?.error,
      message: failure?.message,
      details: firstPlacementFailure?.details ?? base.details,
      placementResults: outcomes,
    };
  }

  // Fill in skipped segments so the UI can show the correct X/Y total
  for (let i = segmentResults.length; i < effectiveSegments.length; i++) {
    segmentResults.push({ index: i, success: false, error: "Skipped due to earlier failure" });
  }

  const overallSuccess = segmentResults.every((s) => s.success);
  const base = rootResult ?? {
    accountId: account.id,
    platform: account.platform,
    success: false,
    error: "No segments to post",
  };

  if (effectiveSegments.length > 1) {
    const failed = segmentResults.find((segment) => !segment.success);
    return {
      ...base,
      success: overallSuccess,
      ...(failed ? { error: failed.error, message: failed.message, details: failed.details ?? base.details } : {}),
      threadResults: segmentResults,
    };
  }
  return base;
}

/**
 * A video's own thumbnail is the preview frame made at upload. YouTube would treat it as a custom
 * thumbnail, which many channels cannot use, so only one chosen in the YouTube options is sent.
 */
export function platformMedia(platform: string, media: Media[]): Media[] {
  if (platform !== "youtube") return media;
  return media.map((item) => (item.type === "video" ? { ...item, thumbnailUrl: undefined } : item));
}

function mapMediaFilesToSdk(mediaFiles: MediaFile[]): Media[] {
  return mediaFiles.map((file): Media => {
    if (file.type === "image") {
      return {
        type: "image",
        altText: file.altText,
        url: file.url,
        size: file.size,
        contentType: file.contentType,
      };
    }
    if (file.type === "document") {
      return {
        type: "document",
        url: file.url,
        size: file.size,
        contentType: file.contentType,
        title: file.title,
        filename: file.filename,
      };
    }
    return {
      type: "video",
      url: file.url,
      size: file.size,
      contentType: file.contentType,
      thumbnailUrl: file.thumbnailUrl,
      durationSec: file.durationSec,
    };
  });
}

function buildAccountSegments(
  accountId: string,
  rootMessage: string,
  rootMediaFiles: MediaFile[],
  sharedThread: ThreadSegment[],
  accountOverrides?: AccountOverridesMap,
): AccountSegment[] {
  const override = accountOverrides?.[accountId];
  const message = override?.message ?? rootMessage;
  const mediaFiles = override?.media ?? rootMediaFiles;
  const thread = override?.thread ?? sharedThread;

  return [
    { message, mediaFiles },
    ...thread.map((segment) => ({
      message: segment.message ?? "",
      mediaFiles: segment.media ?? [],
    })),
  ];
}

/**
 * Posts content to multiple accounts. Accounts are always resolved scoped to
 * `userId` — callers validate ownership at their API boundary, but the
 * constraint is enforced here too so no future call site can post to another
 * user's connected accounts.
 */
async function postToAccountsInternal(
  userId: string,
  message: string,
  mediaFiles: MediaFile[],
  accountIds: string[],
  accountOptions?: AccountOptionsMap,
  accountOverrides?: AccountOverridesMap,
  thread?: ThreadSegment[],
  quoteTargets?: AccountQuoteTarget[],
  onResult?: PostingResultCallback,
  observability?: PostingObservabilityContext,
  tiktokRetryApproved = false,
  previousResults?: AccountResultsMap | null,
): Promise<PostingResult[]> {
  const startTime = Date.now();
  const log = postingLogger.child({
    fn: "postToAccounts",
    userId,
    userEmail: observability?.userEmail,
    userName: observability?.userName,
    postId: observability?.postId,
    postingSource: observability?.source,
    scheduledFor: observability?.scheduledFor,
    ...contentLogContext(message),
  });

  log.info(
    {
      accountCount: accountIds.length,
      accountIds,
      mediaFileCount: mediaFiles.length,
      threadSegmentCount: thread?.length ?? 0,
    },
    "Starting post to accounts",
  );

  try {
    // Fetch all connected accounts
    log.debug("Fetching connected accounts from database");
    const storedAccounts = await prisma.connectedAccount.findMany({
      where: {
        id: {
          in: accountIds,
        },
        userId,
      },
    });

    const accounts = storedAccounts.map((account) => decryptConnectedAccountSecrets(account));

    log.debug({ foundCount: accounts.length }, "Found accounts in database");

    if (accounts.length === 0) {
      log.warn({ accountIds }, "No accounts found for the provided IDs");
      throw new Error("No accounts found");
    }

    // Log account details
    accounts.forEach((account) => {
      log.debug(
        { platform: account.platform, accountId: account.id, username: account.username || account.platformAccountId },
        "Account found",
      );
    });

    const sharedThread = thread ?? [];
    const quoteTargetByAccountId = new Map((quoteTargets ?? []).map((target) => [target.accountId, target]));

    // Every post is a list of segments per account (a plain post is a thread
    // of length 1; overrides swap in per-account message/media/thread). One
    // MediaResolver is shared across the whole call so identical media is
    // downloaded/uploaded once regardless of account count.
    const resolver = new MediaResolver();

    let results: PostingResult[];
    try {
      results = await Promise.all(
        accounts.map(async (account) => {
          const segments = buildAccountSegments(account.id, message, mediaFiles, sharedThread, accountOverrides);
          const result = await withAccountPublishSpan(
            "post",
            account.platform,
            {
              "enduser.id": userId,
              "simplepost.account.id": account.id,
              ...(observability?.postId ? { "simplepost.post.id": observability.postId } : {}),
              "simplepost.segment_count": segments.length,
              "simplepost.has_media": segments.some((segment) => segment.mediaFiles.length > 0),
            },
            () =>
              postSegmentsToAccount(
                segments,
                account,
                resolver,
                accountOptions,
                quoteTargetByAccountId.get(account.id),
                observability?.postId,
                tiktokRetryApproved,
                previousResults?.[account.id]?.placementResults,
                userId,
              ),
          );

          const partial =
            [...(result.threadResults ?? []), ...(result.placementResults ?? [])].some((entry) => entry.success) &&
            (!result.success ||
              [...(result.threadResults ?? []), ...(result.placementResults ?? [])].some((entry) => !entry.success));
          if (result.platform !== "threads" || !getThreadsVideoProcessing(result.details)) {
            // One row per post and account: a retry replaces the earlier result and counts the attempt.
            await recordFunnelEvent(userId, "publish_destination", {
              channel: "api",
              ...(observability?.postId ? { key: `${observability.postId}:${account.id}`, keepLatest: true } : {}),
              internalAccounts: "flag",
              properties: {
                platform: mapPlatformName(result.platform),
                outcome: partial ? "partial" : result.success ? "succeeded" : "failed",
                reason: publishReasonCode(result),
              },
            });
          }

          // Progress reporting is best-effort. A disconnected streaming client
          // must never turn a successful platform publish into a failed one.
          try {
            onResult?.(result);
          } catch (progressError) {
            log.warn(
              { err: serializeError(progressError), accountId: result.accountId },
              "Failed to report platform posting progress",
            );
          }

          return result;
        }),
      );
    } finally {
      log.debug("Cleaning up temporary media files");
      await resolver.cleanup();
    }

    const successCount = results.filter((r) => r.success).length;
    const failureCount = results.filter((r) => !r.success).length;
    log.info({ successCount, failureCount, durationMs: Date.now() - startTime }, "Posting complete");

    results.forEach((result) => {
      if (result.success) {
        log.info(
          {
            platform: result.platform,
            platformPostId: result.postId,
            postUrl: result.postUrl || null,
            credentialsRefreshed: !!result.extraData?.refreshedCredentials,
          },
          "Platform post succeeded",
        );
      } else if (result.platform !== "threads" || !getThreadsVideoProcessing(result.details)) {
        // deferPostRetry reports these once it knows whether the retry was saved.
        if (observability?.postId && isMetaMediaRetry(result)) return;
        const account = accounts.find((candidate) => candidate.id === result.accountId);
        log.error(
          {
            accountId: result.accountId,
            accountUsername: account?.username || account?.displayName || account?.platformAccountId,
            accountHandle: resultAccountHandle(result, account),
            platform: result.platform,
            error: result.error,
            message: result.message,
            details: sanitizeForJson(result.details),
            failedSegments: result.threadResults?.filter((segment) => !segment.success),
          },
          "Platform post failed",
        );
      }
    });

    return results;
  } catch (error) {
    const durationMs = Date.now() - startTime;
    log.error({ err: serializeError(error), durationMs }, "Fatal error in postToAccounts");
    throw error;
  }
}

export async function postToAccounts(...args: Parameters<typeof postToAccountsInternal>): Promise<PostingResult[]> {
  const { 0: userId, 2: mediaFiles, 3: accountIds, 6: thread, 9: observability } = args;
  return withPostingBatch(
    "post",
    "simplepost.publish",
    {
      "simplepost.account_count": accountIds.length,
      "simplepost.media_count": mediaFiles.length,
      "simplepost.thread_segment_count": thread?.length ?? 0,
      "enduser.id": userId,
      ...(observability?.postId ? { "simplepost.post.id": observability.postId } : {}),
      ...(observability?.source ? { "simplepost.source": observability.source } : {}),
    },
    () => postToAccountsInternal(...args),
  );
}

async function repostSingleTarget(
  account: ConnectedAccount,
  target: AccountRepostTarget,
  accountOptions: AccountOptionsMap | undefined,
  log: Logger,
): Promise<PostingResult> {
  const platform = mapPlatformName(account.platform);
  if (!isRepostCapablePlatform(platform)) {
    return {
      accountId: account.id,
      platform: account.platform,
      success: false,
      error: PostErrorType.INVALID_CONTENT,
      message: `${account.platform} does not support reposting through SimplePost.`,
    };
  }

  return withAccountLock(account.id, async () => {
    let freshAccount = await reloadAccountSecrets(account);
    const refreshResult = await refreshConnectedAccountIfNeeded(freshAccount, {
      minValidityMs: POST_CREDENTIAL_MIN_VALIDITY_MS,
      reason: "post",
    });
    if (refreshResult.error) {
      return {
        accountId: account.id,
        error: "CREDENTIALS_ERROR",
        message: refreshResult.error,
        platform: account.platform,
        success: false,
      };
    }
    freshAccount = refreshResult.account;
    const options = meterXRequests(buildPostOptions(freshAccount, accountOptions), freshAccount.userId);

    const results = await sdkRepost({
      target,
      platforms: [platform],
      options,
    });
    const result = results.get(platform);

    if (result?.extraData?.refreshedCredentials) {
      applyRefreshedCredentialsToAccount(freshAccount, result.extraData.refreshedCredentials);
      await persistRefreshedCredentials(freshAccount, result.extraData.refreshedCredentials, log);
    }

    if (result?.error === PostErrorType.NO_ERROR) {
      const repostId = result.id ?? target.postId;
      const postUrl =
        result.url ??
        target.postUrl ??
        (repostId
          ? generatePostUrl(platform, repostId, {
              username: freshAccount.username ?? undefined,
              platformAccountId: freshAccount.platformAccountId ?? undefined,
            })
          : undefined);

      return {
        accountId: account.id,
        platform: account.platform,
        success: true,
        postId: repostId,
        postUrl,
        message: result.message,
        details: sanitizeForJson(result.details),
        platformData: result.extraData?.platformData,
        extraData: result.extraData,
      };
    }

    const errorMsg = result?.error || "Unknown error occurred";
    await recordRevokedMetaSession(freshAccount, result?.details).catch((error: unknown) => {
      log.warn({ err: serializeError(error) }, "Could not record revoked account session");
    });
    return {
      accountId: account.id,
      platform: account.platform,
      success: false,
      error: errorMsg,
      message: result?.message ?? errorMsg,
      details: sanitizeForJson(result?.details),
      platformData: result?.extraData?.platformData,
      extraData: result?.extraData,
    };
  });
}

async function repostToAccountsInternal(
  userId: string,
  targets: AccountRepostTarget[],
  accountOptions?: AccountOptionsMap,
  observability?: PostingObservabilityContext,
): Promise<PostingResult[]> {
  const log = postingLogger.child({
    fn: "repostToAccounts",
    userId,
    userEmail: observability?.userEmail,
    userName: observability?.userName,
    postId: observability?.postId,
    postingSource: observability?.source,
    ...contentLogContext(observability?.content),
  });
  const targetByAccountId = new Map(targets.map((target) => [target.accountId, target]));
  const accountIds = [...targetByAccountId.keys()];

  const storedAccounts = await prisma.connectedAccount.findMany({
    where: {
      id: { in: accountIds },
      userId,
    },
  });

  const accounts = storedAccounts.map((account) => decryptConnectedAccountSecrets(account));
  const foundIds = new Set(accounts.map((account) => account.id));
  const missingResults: PostingResult[] = accountIds
    .filter((accountId) => !foundIds.has(accountId))
    .map((accountId) => ({
      accountId,
      platform: "unknown",
      success: false,
      error: "ACCOUNT_NOT_FOUND",
      message: "Account was not found or no longer belongs to this user.",
    }));

  const results: PostingResult[] = await Promise.all(
    accounts.map((account) => {
      const target = targetByAccountId.get(account.id);
      if (!target) {
        return Promise.resolve({
          accountId: account.id,
          platform: account.platform,
          success: false,
          error: PostErrorType.INVALID_CONTENT,
          message: "No repost target was provided for this account.",
        });
      }

      const accountUsername = account.username || account.displayName || account.platformAccountId;
      const accountLog = log.child({
        accountId: account.id,
        accountUsername,
        accountHandle: getPlatformAccountHandle(account.platform, account.username),
        platform: account.platform,
      });
      return withAccountPublishSpan(
        "repost",
        account.platform,
        {
          "enduser.id": userId,
          "simplepost.account.id": account.id,
          ...(observability?.postId ? { "simplepost.post.id": observability.postId } : {}),
        },
        () =>
          runDurablePublish(
            {
              postId: observability?.postId ?? randomUUID(),
              accountId: account.id,
              platform: account.platform,
              operation: "repost",
              segment: 0,
              fingerprint: publishFingerprint({ target, options: accountOptions?.[account.id] }),
            },
            () => repostSingleTarget(account, target, accountOptions, accountLog),
          ),
      );
    }),
  );

  const allResults = [...missingResults, ...results];
  for (const result of allResults) {
    if (!result.success) {
      const account = accounts.find((candidate) => candidate.id === result.accountId);
      log.error(
        {
          accountId: result.accountId,
          accountUsername: account?.username || account?.displayName || account?.platformAccountId,
          accountHandle: resultAccountHandle(result, account),
          platform: result.platform,
          error: result.error,
          message: result.message,
          details: sanitizeForJson(result.details),
        },
        "Platform repost failed",
      );
    }
  }
  return allResults;
}

export async function repostToAccounts(...args: Parameters<typeof repostToAccountsInternal>): Promise<PostingResult[]> {
  const [userId, targets, , observability] = args;
  return withPostingBatch(
    "repost",
    "simplepost.repost",
    {
      "simplepost.account_count": targets.length,
      "enduser.id": userId,
      ...(observability?.postId ? { "simplepost.post.id": observability.postId } : {}),
      ...(observability?.source ? { "simplepost.source": observability.source } : {}),
    },
    () => repostToAccountsInternal(...args),
  );
}

async function commentSingleTarget(
  account: ConnectedAccount,
  text: string,
  target: AccountCommentTarget,
  accountOptions: AccountOptionsMap | undefined,
  log: Logger,
): Promise<PostingResult> {
  const platform = mapPlatformName(account.platform);
  if (!isFirstCommentCapablePlatform(platform)) {
    return {
      accountId: account.id,
      platform: account.platform,
      success: false,
      error: PostErrorType.INVALID_CONTENT,
      message: `${account.platform} does not support first comments through SimplePost.`,
    };
  }
  if (!hasFirstCommentPermission(platform, account.scope)) {
    return {
      accountId: account.id,
      platform: account.platform,
      success: false,
      error: PostErrorType.PUBLISH_REJECTED,
      message: `${account.platform} account is missing comment permissions required for first comments.`,
    };
  }

  return withAccountLock(account.id, async () => {
    let freshAccount = await reloadAccountSecrets(account);
    const refreshResult = await refreshConnectedAccountIfNeeded(freshAccount, {
      minValidityMs: POST_CREDENTIAL_MIN_VALIDITY_MS,
      reason: "post",
    });
    if (refreshResult.error) {
      return {
        accountId: account.id,
        error: "CREDENTIALS_ERROR",
        message: refreshResult.error,
        platform: account.platform,
        success: false,
      };
    }
    freshAccount = refreshResult.account;
    const options = meterXRequests(buildPostOptions(freshAccount, accountOptions), freshAccount.userId);

    const results = await sdkComment({
      text,
      target,
      platforms: [platform],
      options,
    });
    const result = results.get(platform);

    if (result?.extraData?.refreshedCredentials) {
      applyRefreshedCredentialsToAccount(freshAccount, result.extraData.refreshedCredentials);
      await persistRefreshedCredentials(freshAccount, result.extraData.refreshedCredentials, log);
    }

    if (result?.error === PostErrorType.NO_ERROR) {
      const commentId = result.id ?? target.postId;
      const postUrl =
        result.url ??
        (platform === "x" || platform === "bluesky" || platform === "threads" || platform === "telegram"
          ? generatePostUrl(platform, commentId, {
              username: freshAccount.username ?? undefined,
              platformAccountId: freshAccount.platformAccountId ?? undefined,
            })
          : target.postUrl);

      return {
        accountId: account.id,
        platform: account.platform,
        success: true,
        postId: commentId,
        postUrl,
        message: result.message,
        details: sanitizeForJson(result.details),
        platformData: result.extraData?.platformData,
        extraData: result.extraData,
      };
    }

    const errorMsg = result?.error || "Unknown error occurred";
    await recordRevokedMetaSession(freshAccount, result?.details).catch((error: unknown) => {
      log.warn({ err: serializeError(error) }, "Could not record revoked account session");
    });
    return {
      accountId: account.id,
      platform: account.platform,
      success: false,
      error: errorMsg,
      message: result?.message ?? errorMsg,
      details: sanitizeForJson(result?.details),
      platformData: result?.extraData?.platformData,
      extraData: result?.extraData,
    };
  });
}

async function commentOnAccountsInternal(
  userId: string,
  text: string,
  targets: AccountCommentTarget[],
  accountOptions?: AccountOptionsMap,
  observability?: PostingObservabilityContext,
): Promise<PostingResult[]> {
  const log = postingLogger.child({
    fn: "commentOnAccounts",
    userId,
    userEmail: observability?.userEmail,
    userName: observability?.userName,
    postId: observability?.postId,
    postingSource: observability?.source,
    ...contentLogContext(text),
  });
  const targetByAccountId = new Map(targets.map((target) => [target.accountId, target]));
  const accountIds = [...targetByAccountId.keys()];

  const storedAccounts = await prisma.connectedAccount.findMany({
    where: {
      id: { in: accountIds },
      userId,
    },
  });

  const accounts = storedAccounts.map((account) => decryptConnectedAccountSecrets(account));
  const foundIds = new Set(accounts.map((account) => account.id));
  const missingResults: PostingResult[] = accountIds
    .filter((accountId) => !foundIds.has(accountId))
    .map((accountId) => ({
      accountId,
      platform: "unknown",
      success: false,
      error: "ACCOUNT_NOT_FOUND",
      message: "Account was not found or no longer belongs to this user.",
    }));

  const results: PostingResult[] = await Promise.all(
    accounts.map((account) => {
      const target = targetByAccountId.get(account.id);
      if (!target) {
        return Promise.resolve({
          accountId: account.id,
          platform: account.platform,
          success: false,
          error: PostErrorType.INVALID_CONTENT,
          message: "No comment target was provided for this account.",
        });
      }

      const accountUsername = account.username || account.displayName || account.platformAccountId;
      const accountLog = log.child({
        accountId: account.id,
        accountUsername,
        accountHandle: getPlatformAccountHandle(account.platform, account.username),
        platform: account.platform,
      });
      return withAccountPublishSpan(
        "post",
        account.platform,
        {
          "enduser.id": userId,
          "simplepost.account.id": account.id,
          ...(observability?.postId ? { "simplepost.post.id": observability.postId } : {}),
        },
        () =>
          runDurablePublish(
            {
              postId: observability?.postId ?? randomUUID(),
              accountId: account.id,
              platform: account.platform,
              operation: "first_comment",
              segment: 0,
              fingerprint: publishFingerprint({ text, target, options: accountOptions?.[account.id] }),
            },
            () => commentSingleTarget(account, text, target, accountOptions, accountLog),
          ),
      );
    }),
  );

  const allResults = [...missingResults, ...results];
  for (const result of allResults) {
    if (!result.success) {
      const account = accounts.find((candidate) => candidate.id === result.accountId);
      log.error(
        {
          accountId: result.accountId,
          accountUsername: account?.username || account?.displayName || account?.platformAccountId,
          accountHandle: resultAccountHandle(result, account),
          platform: result.platform,
          error: result.error,
          message: result.message,
          details: sanitizeForJson(result.details),
        },
        "Platform first comment failed",
      );
    }
  }
  return allResults;
}

export async function commentOnAccounts(
  ...args: Parameters<typeof commentOnAccountsInternal>
): Promise<PostingResult[]> {
  const [userId, , targets, , observability] = args;
  return withPostingBatch(
    "post",
    "simplepost.first_comment",
    {
      "simplepost.account_count": targets.length,
      "enduser.id": userId,
      ...(observability?.postId ? { "simplepost.post.id": observability.postId } : {}),
      ...(observability?.source ? { "simplepost.source": observability.source } : {}),
    },
    () => commentOnAccountsInternal(...args),
  );
}

/**
 * Gets a summary of posting results
 */
export function getPostingSummary(results: PostingResult[]): {
  successCount: number;
  failureCount: number;
  overallSuccess: boolean;
} {
  const successCount = results.filter((r) => r.success).length;
  const failureCount = results.filter((r) => !r.success).length;

  return {
    successCount,
    failureCount,
    overallSuccess: successCount > 0 && failureCount === 0,
  };
}

/**
 * Settings for one leg of a Meta "both" placement. Feed-only Instagram fields
 * stay on the feed post or Reel. The Story leg is sent without them.
 */
// Keep this list aligned with INSTAGRAM_STORY_OMITTED_OPTION_KEYS in the SDK.
const INSTAGRAM_STORY_OMITTED_OPTIONS = [
  "paidPartnership",
  "collaborators",
  "locationId",
  "shareToFeed",
  "coverUrl",
  "thumbOffsetMs",
  "audioName",
  "trialGraduation",
  "productTags",
  "brandedContentSponsorIds",
  "poll",
  "commentPrompt",
] as const;

function placementSettings(settings: AccountOptionsMap[string] | undefined, placement: PlacementResult["placement"]) {
  if (placement !== "story" || settings?.placement !== "both" || !settings) return settings;
  const storySettings = { ...settings };
  for (const key of INSTAGRAM_STORY_OMITTED_OPTIONS) delete storySettings[key];
  return storySettings;
}
