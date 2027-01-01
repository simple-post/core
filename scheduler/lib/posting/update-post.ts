import { IMAGE_FIT_HELP } from "@simple-post/sdk";

import { getTrialExpiryScheduleWarning } from "@/lib/billing/schedule-warning";
import {
  assertCanCreatePost,
  getBillingStatus,
  lockUserForQuota,
  toBillingSocialAccounts,
} from "@/lib/billing/subscriptions";
import { getChargedTrialAccounts } from "@/lib/billing/trial";
import { assertPostCategory } from "@/lib/categories/service";
import { PostsModel } from "@/lib/db";
import { requireBigBang } from "@/lib/features";
import { executeImmediateFirstComment } from "@/lib/first-comment/dispatch";
import { buildPublishedFirstCommentState, normalizeFirstCommentSettings } from "@/lib/first-comment/settings";
import { serverMessage } from "@/lib/i18n/server";
import { joinedValidationMessages } from "@/lib/i18n/validation-display";
import { resolveCampaignUtm } from "@/lib/link-utm/access";
import { keepFittedMedia, tagPostContent } from "@/lib/link-utm/apply";
import { ingestPostMedia } from "@/lib/media-ingestion";
import { postToAccounts, getPostingSummary } from "@/lib/posting";
import type { PostingResultCallback } from "@/lib/posting";
import { mergeAccountResults, videoPlacementsChanged } from "@/lib/posting/account-results";
import {
  latestPublishTime,
  parseAccountScheduleEntries,
  planAccountSchedules,
  withoutFailedAccountResults,
  type AccountScheduleRow,
} from "@/lib/posting/account-schedules";
import { deferPostRetry } from "@/lib/posting/defer-post-retry";
import { sanitizePostingResult } from "@/lib/posting/progress-stream";
import { recyclingPlan, scheduleRepeats } from "@/lib/posting/recycling";
import { getCredentialIssuesForSchedule } from "@/lib/posting/schedule-credentials";
import { isConfirmedUnattemptedScheduledPost } from "@/lib/posting/scheduled-preflight-failure";
import { longestThreadLength } from "@/lib/posting/thread-length";
import { getTikTokPostRecovery } from "@/lib/posting/tiktok-recovery";
import { computeNextSlotTimes } from "@/lib/posting-slots/next-slot";
import { prisma } from "@/lib/prisma";
import { validateQuoteSource } from "@/lib/quote/source";
import { buildQuoteTargets } from "@/lib/quote/targets";
import { buildPublishedRepostState, normalizeRepostSettings } from "@/lib/repost/settings";
import { requireBigBangScheduling } from "@/lib/scheduling/access";
import { resolveAccountsWorkspace } from "@/lib/scheduling/workspace-scope";
import {
  NotFoundError,
  ConflictError,
  BadRequestError,
  ApiError,
  ValidationError,
  sanitizeForJson,
} from "@/lib/utils/errors";
import { deleteMediaFiles, deleteStorageUrls, getRemovedAccountOptionThumbnailUrls } from "@/lib/utils/media-cleanup";
import { queueStorageDeletion } from "@/lib/utils/storage-lifecycle";
import { hasDocumentMedia } from "@/lib/validation/document-content";
import { requiredDraftImageFittingErrors } from "@/lib/validation/draft-image-fitting";
import { validatePostForAccounts } from "@/lib/validation/sdk-validation";
import { updatePostSchema, usesAdvancedScheduling } from "@/lib/validations/posts";
import {
  SCHEDULED_TIME_PAST_MESSAGE,
  getScheduledForValueError,
  parseScheduledForValue,
} from "@/lib/validations/scheduled-time";
import { dispatchPostWebhooks } from "@/lib/webhooks";
import { assertSupportedAccounts, assertSupportedPost } from "@/lib/youtube/api-access";
import type { AccountResultsMap, MediaFile, PostingMode, ThreadSegmentResult } from "@/types";

function resolveScheduledFor(
  postingMode: PostingMode,
  scheduledForValue?: string,
  currentScheduledFor?: Date | null,
): Date | null {
  if (postingMode === "draft") {
    return null;
  }

  if (postingMode === "now") {
    return new Date();
  }

  if (!scheduledForValue) {
    if (currentScheduledFor) {
      if (currentScheduledFor <= new Date()) {
        throw new BadRequestError(serverMessage(SCHEDULED_TIME_PAST_MESSAGE), "INVALID_SCHEDULED_TIME");
      }
      return currentScheduledFor;
    }
    throw new BadRequestError(
      serverMessage("Choose a date and time before scheduling this post."),
      "INVALID_SCHEDULED_TIME",
    );
  }

  const scheduledForError = getScheduledForValueError(scheduledForValue);
  if (scheduledForError) {
    throw new BadRequestError(serverMessage(scheduledForError), "INVALID_SCHEDULED_TIME");
  }

  return parseScheduledForValue(scheduledForValue)!;
}

/** Accounts a manual retry of a failed staggered post publishes again. */
function retriedStaggeredAccountIds(post: {
  accountIds: string[];
  accountResults?: AccountResultsMap | null;
  accountSchedules?: AccountScheduleRow[] | null;
}): string[] {
  const now = Date.now();
  const rowByAccount = new Map((post.accountSchedules ?? []).map((row) => [row.accountId, row.scheduledFor]));
  return post.accountIds.filter((accountId) => {
    const result = post.accountResults?.[accountId];
    if (result) return !result.success;
    const at = rowByAccount.get(accountId);
    return !at || at.getTime() <= now;
  });
}

async function getScheduleWarnings(userId: string, scheduledFor: Date | null) {
  if (!scheduledFor) return [];
  const warning = getTrialExpiryScheduleWarning(await getBillingStatus(userId), scheduledFor);
  return warning ? [warning] : [];
}

export async function executePostUpdate(
  userId: string,
  id: string,
  body: unknown,
  onPostingResult?: PostingResultCallback,
  external = false,
) {
  const repository = new PostsModel(userId);

  // Get the current post
  const currentPost = await repository.getPostById(id, external);
  if (!currentPost) {
    throw new NotFoundError(serverMessage("Post not found"));
  }
  if (currentPost.status !== "scheduled" && currentPost.status !== "draft" && currentPost.status !== "failed") {
    throw new BadRequestError(serverMessage("Only scheduled posts, drafts and failed posts can be edited"));
  }

  // Parse and validate body
  let validated = updatePostSchema.parse(body);
  // Categories, per-account times and next-slot scheduling are BIGBANG-only.
  if (usesAdvancedScheduling(validated)) await requireBigBangScheduling(userId);
  if (hasDocumentMedia(validated) || validated.firstComment?.enabled) {
    await requireBigBang(userId);
  }
  if (external) {
    await assertSupportedAccounts(userId, validated.accountIds);
    const quoteId = validated.quotePostId ?? currentPost.quotePostId;
    if (quoteId) await assertSupportedPost(userId, quoteId);
  }
  if (validated.expectedUpdatedAt && validated.expectedUpdatedAt !== currentPost.updatedAt.toISOString()) {
    throw new ConflictError(serverMessage("This post changed. Reload it before saving or publishing."));
  }
  const isRetry = currentPost.status === "failed";
  const currentSchedules: AccountScheduleRow[] = currentPost.accountSchedules ?? [];
  const isStaggered = currentSchedules.length > 0;
  // A partially delivered post can lose its staggered rows on withdrawal. Keep receipts across subsequent edits.
  const keepPublishingResults =
    isRetry ||
    Object.values(currentPost.accountResults ?? {}).some(
      (result) => result.success || result.placementResults?.length,
    ) ||
    ((currentPost.status === "draft" || isStaggered) && Object.keys(currentPost.accountResults ?? {}).length > 0);
  if (keepPublishingResults) {
    const accountOptions = { ...currentPost.accountOptions, ...validated.accountOptions };
    if (videoPlacementsChanged(currentPost.accountIds, currentPost.accountOptions, accountOptions)) {
      throw new BadRequestError(serverMessage("Retries use the original video placements."));
    }
    validated = { ...validated, accountOptions };
  }
  if (isRetry) {
    if (validated.accountIds.some((accountId) => !currentPost.accountIds.includes(accountId)))
      throw new BadRequestError(
        serverMessage("A retry cannot add accounts. Duplicate the post to target new accounts."),
      );
    const checkpoints = await prisma.publishCheckpoint.count({ where: { postId: id } });
    const safelyUnattempted = currentPost.accountIds.every((accountId) =>
      ["CREDENTIALS_ERROR", "ACCOUNT_NOT_FOUND", "LOCAL_RATE_LIMIT"].includes(
        currentPost.accountResults?.[accountId]?.error ?? "",
      ),
    );
    if (!checkpoints && !safelyUnattempted && !(await isConfirmedUnattemptedScheduledPost(currentPost)))
      throw new BadRequestError(
        serverMessage(
          "This post has no durable publishing record. Check its platform results, then explicitly duplicate only the content that still needs publishing.",
        ),
      );
  }
  validated = await ingestPostMedia(userId, validated, {
    onUploaded: async (url) => {
      await prisma.$transaction((tx) => queueStorageDeletion(tx, userId, url));
    },
  });
  const currentPostingMode: PostingMode = currentPost.status === "draft" ? "draft" : "schedule";
  const nextSlot = validated.postingMode === "next_slot";
  const postingMode: PostingMode =
    validated.postingMode === "next_slot"
      ? "schedule"
      : (validated.postingMode ?? (validated.scheduledFor ? "schedule" : currentPostingMode));
  // Withdrawal must never turn an ambiguous provider response into a fresh send.
  if (
    currentPost.status === "draft" &&
    postingMode !== "draft" &&
    validated.accountIds.some(
      (accountId) => currentPost.accountResults?.[accountId]?.error === "PUBLISH_OUTCOME_UNKNOWN",
    )
  ) {
    throw new BadRequestError(
      serverMessage(
        "This post has no durable publishing record. Check its platform results, then explicitly duplicate only the content that still needs publishing.",
      ),
    );
  }
  const explicitAccountSchedules = (validated.accountSchedules?.length ?? 0) > 0;
  const tiktokRetryApproved =
    postingMode !== "draft" &&
    (isRetry ||
      validated.scheduledFor !== undefined ||
      nextSlot ||
      explicitAccountSchedules ||
      postingMode === "now") &&
    Boolean(getTikTokPostRecovery(currentPost));

  const finalAccountIds = isRetry ? currentPost.accountIds : validated.accountIds;
  const effectiveCategoryId = validated.categoryId === undefined ? currentPost.categoryId : validated.categoryId;
  let workspaceId: string | null = null;
  if (validated.categoryId) workspaceId = await assertPostCategory(userId, validated.categoryId, finalAccountIds);
  else if (nextSlot) workspaceId = await resolveAccountsWorkspace(userId, finalAccountIds);

  // Failed accounts of a staggered post are retried by clearing their failure
  // entries, which makes them due again; successes are kept.
  const retainedAccountResults =
    isRetry && isStaggered && postingMode === "schedule"
      ? withoutFailedAccountResults(currentPost.accountResults)
      : currentPost.accountResults;

  // A retry resets only the accounts it retries: the ones with a failure entry,
  // plus never-attempted accounts whose own time has already passed. Other
  // never-attempted accounts keep their rows; successes are frozen.
  const retriedAccountIds = isRetry && isStaggered ? retriedStaggeredAccountIds(currentPost) : undefined;

  let scheduledFor: Date | null;
  let accountSchedulesUpdate: AccountScheduleRow[] | undefined;
  const clearSchedules = validated.accountSchedules?.length === 0 || postingMode === "now";
  if (postingMode !== "now" && (nextSlot || explicitAccountSchedules || (isStaggered && !clearSchedules))) {
    if (validated.scheduledFor && postingMode === "schedule") {
      const scheduledForError = getScheduledForValueError(validated.scheduledFor);
      if (scheduledForError) throw new BadRequestError(serverMessage(scheduledForError), "INVALID_SCHEDULED_TIME");
    }
    const requested = nextSlot
      ? await computeNextSlotTimes({
          userId,
          workspaceId,
          categoryId: effectiveCategoryId,
          accountIds: finalAccountIds,
          timeZone: validated.timeZone,
          excludePostId: id,
        })
      : explicitAccountSchedules
        ? parseAccountScheduleEntries(validated.accountSchedules!)
        : undefined;
    const plan = planAccountSchedules({
      mode: postingMode,
      accountIds: finalAccountIds,
      attemptedAccountIds: keepPublishingResults ? Object.keys(retainedAccountResults ?? {}) : [],
      existingRows: currentSchedules,
      requested,
      plainScheduledFor: validated.scheduledFor ? new Date(validated.scheduledFor) : undefined,
      plainAccountIds: retriedAccountIds,
    });
    scheduledFor =
      postingMode === "schedule" && !plan.scheduledFor
        ? resolveScheduledFor(postingMode, validated.scheduledFor, currentPost.scheduledFor)
        : plan.scheduledFor;
    accountSchedulesUpdate = plan.rows.length > 0 || isStaggered ? plan.rows : undefined;
  } else {
    scheduledFor = resolveScheduledFor(postingMode, validated.scheduledFor, currentPost.scheduledFor);
    if (clearSchedules && isStaggered) accountSchedulesUpdate = [];
  }
  const publishSchedules = accountSchedulesUpdate ?? [];
  if (isRetry && (validated.repeatDates || validated.repeatRule))
    throw new BadRequestError(serverMessage("Retries cannot repeat."));
  const plan = await recyclingPlan(userId, postingMode === "schedule" ? scheduledFor : null, validated);
  const lastSchedule =
    plan.dates.length > 0 && scheduledFor && plan.last
      ? new Date(
          plan.last.getTime() +
            (latestPublishTime(publishSchedules, scheduledFor) ?? scheduledFor).getTime() -
            scheduledFor.getTime(),
        )
      : latestPublishTime(publishSchedules, scheduledFor);
  const scheduleWarnings = await getScheduleWarnings(userId, postingMode === "schedule" ? lastSchedule : null);
  const quotePostId = validated.quotePostId === undefined ? currentPost.quotePostId : validated.quotePostId;
  const quoteSource = await validateQuoteSource({
    userId: userId,
    quotePostId: quotePostId ?? undefined,
    postingMode,
    scheduledFor,
    currentPostId: id,
  });

  // Media is already uploaded to R2, just use the provided array
  const finalMedia: MediaFile[] = validated.media || [];

  const utm = await resolveCampaignUtm(userId, validated.utm, currentPost.utm);
  const tagged = tagPostContent(
    {
      message: validated.message,
      thread: validated.thread,
      accountOverrides: validated.accountOverrides,
    },
    utm,
  );
  const firstCommentSettings = validated.firstComment
    ? normalizeFirstCommentSettings(validated.firstComment)
    : normalizeFirstCommentSettings({
        enabled: currentPost.firstCommentEnabled,
        text: currentPost.firstCommentText ?? "",
        delayMinutes: currentPost.firstCommentDelayMinutes,
      });

  const validation = await validatePostForAccounts({
    checkAccountReadiness: postingMode !== "draft",
    imageFit: validated.imageFit,
    userId: userId,
    message: tagged.message,
    media: finalMedia,
    accountIds: validated.accountIds,
    accountOptions: validated.accountOptions,
    accountOverrides: tagged.accountOverrides,
    thread: tagged.thread,
    firstComment: firstCommentSettings,
  });
  if (validated.imageFit) keepFittedMedia(validated, tagged);

  if (validation.accounts.length !== validated.accountIds.length) {
    throw new BadRequestError(serverMessage("One or more accounts were not found"));
  }

  const draftImageErrors = await requiredDraftImageFittingErrors({
    errors: validation.summary.errors,
    postingMode,
    userId: userId,
  });
  if ((postingMode !== "draft" && !validation.summary.isValid) || draftImageErrors.length > 0) {
    throw new ValidationError(
      draftImageErrors.length > 0 ? { ...validation, imageFitHelp: IMAGE_FIT_HELP } : validation,
      draftImageErrors.length > 0
        ? serverMessage("The draft contains images that must be fitted before it can be saved. {{help}}", {
            help: serverMessage(IMAGE_FIT_HELP),
          })
        : undefined,
    );
  }

  if (postingMode !== "draft" && scheduledFor) {
    const credentialIssues = await getCredentialIssuesForSchedule({
      userId,
      accountIds: validated.accountIds,
      rows: plan.dates.length > 0 ? [] : publishSchedules,
      scheduledFor: plan.dates.length > 0 ? (lastSchedule ?? scheduledFor) : scheduledFor,
    });
    if (credentialIssues.length > 0) {
      throw new BadRequestError(joinedValidationMessages(credentialIssues, " "));
    }
  }

  // A draft consumed no allowance when it was created, so leaving draft state
  // is where it gets charged. An already scheduled post has paid for the
  // accounts it currently targets, so only newly added ones cost anything.
  const previousAccounts = ["scheduled", "failed"].includes(currentPost.status)
    ? await prisma.connectedAccount.findMany({
        where: { userId: userId, id: { in: currentPost.accountIds } },
        select: { id: true, platform: true },
      })
    : [];
  const replacingSocialAccounts = getChargedTrialAccounts({ ...currentPost, accounts: previousAccounts });

  const repostSettings = validated.repost
    ? normalizeRepostSettings(validated.repost)
    : normalizeRepostSettings({
        enabled: currentPost.repostEnabled,
        delayHours: currentPost.repostDelayHours,
      });

  // Capture removed media before update for R2 cleanup. Include media from
  // every thread segment in the comparison, otherwise removing a segment
  // would orphan its media in R2.
  // Account overrides can reference the same objects (a custom thread is
  // seeded from the common one), so their media counts as kept too.
  const keptMedia = [
    ...finalMedia,
    ...(validated.thread ?? []).flatMap((s) => s.media ?? []),
    ...Object.values(validated.accountOverrides ?? {}).flatMap((override) => [
      ...(override.media ?? []),
      ...(override.thread ?? []).flatMap((s) => s.media ?? []),
    ]),
  ];
  const newMediaUrls = new Set(keptMedia.map((m) => m.url));
  const newMediaThumbnailUrls = new Set(
    keptMedia.map((m) => m.thumbnailUrl).filter((url): url is string => typeof url === "string"),
  );
  const oldThreadMedia = (currentPost.thread ?? []).flatMap((s) => s.media ?? []);
  const removedMedia = [...currentPost.media, ...oldThreadMedia].filter((m) => !newMediaUrls.has(m.url));
  const removedAccountOptionThumbnailUrls = getRemovedAccountOptionThumbnailUrls(
    currentPost.accountOptions,
    validated.accountOptions,
  ).filter((url) => !newMediaUrls.has(url) && !newMediaThumbnailUrls.has(url));

  // Update the post
  const post = await prisma.$transaction(
    async (tx) => {
      await lockUserForQuota(tx, userId);
      await assertCanCreatePost(userId, tx, {
        action: `update_${postingMode}_post`,
        postId: id,
        socialAccounts: toBillingSocialAccounts(validation.accounts),
        replacingSocialAccounts,
        threadSegments: longestThreadLength(validated.accountIds, validated.thread, validated.accountOverrides),
        isDraft: postingMode === "draft",
        isExistingPostUpdate: currentPost.status !== "draft",
      });
      const updated = await repository.updatePost(
        id,
        {
          message: validated.message,
          repeatRule: postingMode === "schedule" ? validated.repeatRule : null,
          accountIds: isRetry ? currentPost.accountIds : validated.accountIds,
          scheduledFor,
          status: postingMode === "now" ? "pending" : postingMode === "schedule" ? "scheduled" : "draft",
          tiktokRetryApproved: postingMode === "schedule" && tiktokRetryApproved,
          errorMessage: null,
          errorDetails: null,
          publishedAt: null,
          threadResults: keepPublishingResults ? currentPost.threadResults : null,
          accountResults: keepPublishingResults ? retainedAccountResults : null,
          accountOptions: validated.accountOptions,
          accountOverrides: validated.accountOverrides,
          repostEnabled: repostSettings.enabled,
          repostDelayHours: repostSettings.delayHours,
          repostDueAt: null,
          repostStatus: "not_applicable",
          repostedAt: null,
          repostResults: null,
          repostErrorMessage: null,
          repostErrorDetails: null,
          firstCommentEnabled: firstCommentSettings.enabled,
          firstCommentText: firstCommentSettings.enabled ? firstCommentSettings.text.trim() : null,
          firstCommentDelayMinutes: firstCommentSettings.delayMinutes,
          firstCommentDueAt: null,
          firstCommentStatus: "not_applicable",
          firstCommentedAt: null,
          firstCommentResults: null,
          firstCommentErrorMessage: null,
          firstCommentErrorDetails: null,
          media: finalMedia,
          thread: validated.thread,
          quotePostId,
          ...(validated.categoryId === undefined ? {} : { categoryId: validated.categoryId }),
          ...(accountSchedulesUpdate === undefined ? {} : { accountSchedules: accountSchedulesUpdate }),
          ...(validated.utm === undefined ? {} : { utm }),
        },
        { status: currentPost.status, updatedAt: currentPost.updatedAt },
        tx,
      );
      if (plan.dates.length > 0)
        await scheduleRepeats(
          tx,
          repository,
          userId,
          updated,
          plan.dates,
          toBillingSocialAccounts(validation.accounts),
        );
      return updated;
    },
    plan.dates.length > 0 ? { timeout: 30_000 } : undefined,
  );

  // Clean up removed media from R2 (best-effort, don't fail the request)
  if (removedMedia.length > 0) {
    await deleteMediaFiles(userId, removedMedia);
  }
  if (removedAccountOptionThumbnailUrls.length > 0) {
    await deleteStorageUrls(userId, removedAccountOptionThumbnailUrls, "removed-account-option-thumbnail");
  }

  if (postingMode !== "now") {
    return {
      post,
      warnings: scheduleWarnings,
    };
  }

  try {
    const quoteTargets = quoteSource ? buildQuoteTargets(quoteSource, validation.accounts) : undefined;
    const results = await postToAccounts(
      userId,
      tagged.message,
      finalMedia,
      validated.accountIds,
      validated.accountOptions,
      tagged.accountOverrides,
      tagged.thread,
      quoteTargets,
      onPostingResult,
      { postId: post.id, source: "api" },
      tiktokRetryApproved,
      keepPublishingResults ? currentPost.accountResults : undefined,
    );
    const summary = getPostingSummary(results);

    const threadResultsByAccount: Record<string, ThreadSegmentResult[]> = keepPublishingResults
      ? { ...currentPost.threadResults }
      : {};
    for (const result of results) {
      if (result.threadResults) threadResultsByAccount[result.accountId] = result.threadResults;
    }
    const hasThreadResults = Object.keys(threadResultsByAccount).length > 0;
    const accountResults = sanitizeForJson(
      mergeAccountResults(keepPublishingResults ? currentPost.accountResults : undefined, results),
    ) as AccountResultsMap;

    const deferred = await deferPostRetry(
      post.id,
      results,
      accountResults,
      threadResultsByAccount,
      tiktokRetryApproved,
      undefined,
      { report: { userId, source: "api", accounts: validation.accounts } },
    );
    if (deferred) {
      // Retry confirmed processing failures and minute limits, preserving successful targets.
    } else if (
      summary.overallSuccess &&
      currentPost.accountIds.every((accountId) => accountResults[accountId]?.success || !isRetry)
    ) {
      const publishedAt = new Date();
      const repostState = buildPublishedRepostState({
        enabled: repostSettings.enabled,
        delayHours: repostSettings.delayHours,
        accountResults,
        publishedAt,
      });
      const firstCommentState = buildPublishedFirstCommentState({
        enabled: firstCommentSettings.enabled,
        text: firstCommentSettings.text,
        delayMinutes: firstCommentSettings.delayMinutes,
        accountResults,
        accounts: validation.accounts,
        accountOptions: validated.accountOptions,
        publishedAt,
      });
      await repository.updatePost(post.id, {
        status: "published",
        publishedAt,
        threadResults: hasThreadResults ? threadResultsByAccount : undefined,
        accountResults,
        repostDueAt: repostState.repostDueAt,
        repostStatus: repostState.repostStatus,
        repostResults: null,
        repostErrorMessage: null,
        repostErrorDetails: null,
        firstCommentDueAt: firstCommentState.firstCommentDueAt,
        firstCommentStatus: firstCommentState.firstCommentStatus,
        firstCommentResults: null,
        firstCommentErrorMessage: null,
        firstCommentErrorDetails: null,
      });
      if (firstCommentState.shouldDispatchImmediately) {
        await executeImmediateFirstComment({
          postId: post.id,
          userId,
          text: firstCommentSettings.text,
          accounts: validation.accounts,
          accountResults,
          accountOptions: validated.accountOptions,
          observability: { source: "api" },
        });
      }
      await dispatchPostWebhooks(userId, "post.published", {
        id: post.id,
        status: "published",
        message: validated.message,
        publishedAt: publishedAt.toISOString(),
        accountResults,
      });
    } else {
      const failedResults = results.filter((result) => !result.success);
      const errorMessage =
        failedResults.length === 1
          ? failedResults[0].message || failedResults[0].error || "Unknown error"
          : failedResults.length > 0
            ? `Failed on ${failedResults.length} platform(s)`
            : "Some accounts still need publishing";
      const errorDetails = sanitizeForJson({
        failedPlatforms: failedResults.map((result) => ({
          accountId: result.accountId,
          platform: result.platform,
          error: result.error,
          message: result.message,
          details: result.details,
          threadResults: result.threadResults,
        })),
      }) as Record<string, unknown>;

      await repository.updatePost(post.id, {
        status: "failed",
        errorMessage,
        errorDetails,
        threadResults: hasThreadResults ? threadResultsByAccount : undefined,
        accountResults,
        repostDueAt: null,
        repostStatus: "not_applicable",
        firstCommentDueAt: null,
        firstCommentStatus: "not_applicable",
      });
      await dispatchPostWebhooks(userId, "post.failed", {
        id: post.id,
        status: "failed",
        message: validated.message,
        errorMessage,
        accountResults,
      });
    }

    const updatedPost = await repository.getPostById(post.id, external);
    const sanitizedResults = results.map((result) => sanitizePostingResult(result));

    return {
      post: updatedPost,
      postingResults: sanitizedResults,
      summary,
    };
  } catch (postingError) {
    const errorMessage = postingError instanceof Error ? postingError.message : "Unknown error during posting";
    const errorDetails = {
      error: postingError instanceof Error ? postingError.message : String(postingError),
      stack: postingError instanceof Error ? postingError.stack : undefined,
    };

    await repository.updatePost(post.id, {
      status: "failed",
      errorMessage,
      errorDetails,
      repostDueAt: null,
      repostStatus: "not_applicable",
      firstCommentDueAt: null,
      firstCommentStatus: "not_applicable",
    });

    throw new ApiError(serverMessage("Publishing could not be confirmed. Check Posts before retrying."), 500);
  }
}
