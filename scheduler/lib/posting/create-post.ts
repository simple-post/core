import { after, type NextRequest, NextResponse } from "next/server";

import { Prisma } from "@prisma/client";
import { IMAGE_FIT_HELP } from "@simple-post/sdk";

import { measurementFailure, recordFunnelEvent } from "@/lib/analytics/events";
import { postStepForMode, recordPostStep, sessionInterface } from "@/lib/analytics/post-steps";
import { getTrialExpiryScheduleWarning } from "@/lib/billing/schedule-warning";
import {
  assertCanCreatePost,
  getBillingStatus,
  lockUserForQuota,
  toBillingSocialAccounts,
} from "@/lib/billing/subscriptions";
import { assertPostCategory } from "@/lib/categories/service";
import { PostsModel } from "@/lib/db";
import { requireBigBang } from "@/lib/features";
import { executeImmediateFirstComment } from "@/lib/first-comment/dispatch";
import { buildPublishedFirstCommentState, normalizeFirstCommentSettings } from "@/lib/first-comment/settings";
import { canonicalMessage, serverMessage } from "@/lib/i18n/server";
import { joinedValidationMessages } from "@/lib/i18n/validation-display";
import { resolveCampaignUtm } from "@/lib/link-utm/access";
import { keepFittedMedia, tagPostContent } from "@/lib/link-utm/apply";
import { createLogger, serializeError } from "@/lib/logger";
import { ingestPostMedia } from "@/lib/media-ingestion";
import { requireAuth } from "@/lib/middleware/auth";
import { postToAccounts, getPostingSummary } from "@/lib/posting";
import type { PostingResultCallback } from "@/lib/posting";
import { toAccountResultsMap } from "@/lib/posting/account-results";
import {
  latestPublishTime,
  parseAccountScheduleEntries,
  planAccountSchedules,
  type AccountScheduleRow,
} from "@/lib/posting/account-schedules";
import { deferPostRetry } from "@/lib/posting/defer-post-retry";
import { sanitizePostingResult } from "@/lib/posting/progress-stream";
import { recyclingPlan, scheduleRepeats } from "@/lib/posting/recycling";
import { getCredentialIssuesForSchedule } from "@/lib/posting/schedule-credentials";
import { longestThreadLength } from "@/lib/posting/thread-length";
import { computeNextSlotTimes } from "@/lib/posting-slots/next-slot";
import { linkPreviewPost } from "@/lib/preview/receipts";
import { prisma } from "@/lib/prisma";
import { validateQuoteSource } from "@/lib/quote/source";
import { buildQuoteTargets } from "@/lib/quote/targets";
import { buildPublishedRepostState, resolvePostRepostSettings } from "@/lib/repost/settings";
import { requireBigBangScheduling } from "@/lib/scheduling/access";
import { resolveAccountsWorkspace } from "@/lib/scheduling/workspace-scope";
import { handleApiError, BadRequestError, ApiError, ValidationError, sanitizeForJson } from "@/lib/utils/errors";
import { queueStorageDeletion } from "@/lib/utils/storage-lifecycle";
import { hasDocumentMedia } from "@/lib/validation/document-content";
import { requiredDraftImageFittingErrors } from "@/lib/validation/draft-image-fitting";
import { validatePostForAccounts } from "@/lib/validation/sdk-validation";
import { createPostSchema, usesAdvancedScheduling } from "@/lib/validations/posts";
import { getScheduledForValueError, parseScheduledForValue } from "@/lib/validations/scheduled-time";
import { dispatchPostWebhooks } from "@/lib/webhooks";
import { assertSupportedAccounts, assertSupportedPost, isExternalRestSession } from "@/lib/youtube/api-access";
import type { AccountResultsMap, MediaFile, PostingMode, ThreadSegmentResult } from "@/types";

const log = createLogger("api:posts");

async function getScheduleWarnings(userId: string, scheduledFor: Date | null) {
  if (!scheduledFor) return [];
  const warning = getTrialExpiryScheduleWarning(await getBillingStatus(userId), scheduledFor);
  return warning ? [warning] : [];
}

function resolveScheduledFor(postingMode: PostingMode, scheduledForValue?: string): Date | null {
  if (postingMode === "draft") {
    return null;
  }

  if (postingMode === "now") {
    return new Date();
  }

  if (!scheduledForValue) {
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

export async function createPost(
  req: NextRequest,
  {
    readBody = (request) => request.json(),
    onPostingResult,
  }: {
    readBody?: (request: NextRequest) => Promise<unknown>;
    onPostingResult?: PostingResultCallback;
  } = {},
) {
  const startTime = Date.now();
  log.info("Received post creation request");

  let measurementUserId: string | null = null;
  try {
    log.debug("Authenticating user");
    const session = await requireAuth(req);
    const userId = session.user.id;
    measurementUserId = userId;
    const postInterface = sessionInterface(session);
    await recordFunnelEvent(userId, "post_create_attempted", {
      channel: postInterface === "chat" ? "mcp" : postInterface === "web" ? "web" : "api",
    });
    log.debug({ userId }, "User authenticated");

    const repository = new PostsModel(userId);

    const parsed = createPostSchema.parse(await readBody(req));
    // Categories, per-account times and next-slot scheduling are BIGBANG-only.
    if (usesAdvancedScheduling(parsed)) await requireBigBangScheduling(userId);
    if (parsed.firstComment?.enabled) {
      await requireBigBang(userId);
    }
    const external = isExternalRestSession(session);
    if (external) {
      await assertSupportedAccounts(userId, parsed.accountIds);
      if (parsed.quotePostId) await assertSupportedPost(userId, parsed.quotePostId);
    }
    log.debug({ postingMode: parsed.postingMode, messageLength: parsed.message.length }, "Request body parsed");
    let validated = { ...parsed, accountIds: [...new Set(parsed.accountIds)] };
    if (hasDocumentMedia(validated)) {
      await requireBigBang(userId);
    }
    log.debug({ accountCount: validated.accountIds.length }, "Validation successful");

    // Idempotent creation: a retried request with the same key returns the
    // originally created post instead of creating (and publishing) again.
    if (validated.idempotencyKey) {
      const existing = await prisma.post.findUnique({
        where: { userId_idempotencyKey: { userId, idempotencyKey: validated.idempotencyKey } },
        select: { id: true },
      });
      if (existing) {
        const existingPost = await repository.getPostById(existing.id, external);
        log.info({ postId: existing.id }, "Idempotency key replay - returning existing post");
        return NextResponse.json(
          {
            post: existingPost,
            replayed: true,
            warnings: await getScheduleWarnings(userId, existingPost?.scheduledFor ?? null),
          },
          { status: 200 },
        );
      }
    }

    validated = await ingestPostMedia(userId, validated, {
      onUploaded: async (url) => {
        await prisma.$transaction((tx) => queueStorageDeletion(tx, userId, url));
      },
    });

    const postingMode: PostingMode = validated.postingMode === "next_slot" ? "schedule" : validated.postingMode;
    const categoryId = validated.categoryId ?? null;
    let workspaceId: string | null = null;
    if (categoryId) workspaceId = await assertPostCategory(userId, categoryId, validated.accountIds);
    else if (validated.postingMode === "next_slot") {
      workspaceId = await resolveAccountsWorkspace(userId, validated.accountIds);
    }

    let scheduledFor: Date | null;
    let accountSchedules: AccountScheduleRow[] = [];
    if (validated.postingMode === "next_slot" || validated.accountSchedules?.length) {
      if (postingMode === "now") {
        throw new BadRequestError(serverMessage("Per-account times require scheduling or saving as a draft."));
      }
      const requested =
        validated.postingMode === "next_slot"
          ? await computeNextSlotTimes({
              userId,
              workspaceId,
              categoryId,
              accountIds: validated.accountIds,
              timeZone: validated.timeZone,
            })
          : parseAccountScheduleEntries(validated.accountSchedules!);
      const plan = planAccountSchedules({ mode: postingMode, accountIds: validated.accountIds, requested });
      scheduledFor = plan.scheduledFor;
      accountSchedules = plan.rows;
    } else {
      scheduledFor = resolveScheduledFor(postingMode, validated.scheduledFor);
    }
    const plan = await recyclingPlan(userId, postingMode === "schedule" ? scheduledFor : null, validated);
    const lastSchedule =
      plan.dates.length > 0 && scheduledFor && plan.last
        ? new Date(
            plan.last.getTime() +
              (latestPublishTime(accountSchedules, scheduledFor) ?? scheduledFor).getTime() -
              scheduledFor.getTime(),
          )
        : latestPublishTime(accountSchedules, scheduledFor);
    const scheduleWarnings = await getScheduleWarnings(userId, postingMode === "schedule" ? lastSchedule : null);
    if (postingMode === "now") {
      log.debug("Posting immediately (now)");
    } else if (postingMode === "schedule") {
      log.debug({ scheduledFor: scheduledFor?.toISOString() }, "Scheduling for future");
    } else {
      log.debug("Saving post as draft");
    }

    const mediaFiles: MediaFile[] = validated.media || [];

    const quoteSource = await validateQuoteSource({
      userId,
      quotePostId: validated.quotePostId,
      postingMode,
      scheduledFor,
    });

    const utm = await resolveCampaignUtm(userId, validated.utm);
    const tagged = tagPostContent(
      {
        message: validated.message,
        thread: validated.thread,
        accountOverrides: validated.accountOverrides,
      },
      utm,
    );
    const validation = await validatePostForAccounts({
      checkAccountReadiness: postingMode !== "draft",
      imageFit: validated.imageFit,
      userId,
      message: tagged.message,
      media: mediaFiles,
      accountIds: validated.accountIds,
      accountOptions: validated.accountOptions,
      accountOverrides: tagged.accountOverrides,
      thread: tagged.thread,
      firstComment: validated.firstComment,
    });
    if (validated.imageFit) keepFittedMedia(validated, tagged);

    if (validation.accounts.length !== validated.accountIds.length) {
      throw new BadRequestError(serverMessage("One or more accounts were not found"));
    }

    const draftImageErrors = await requiredDraftImageFittingErrors({
      errors: validation.summary.errors,
      postingMode,
      userId,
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
        rows: plan.dates.length > 0 ? [] : accountSchedules,
        scheduledFor: plan.dates.length > 0 ? (lastSchedule ?? scheduledFor) : scheduledFor,
      });
      if (credentialIssues.length > 0) {
        throw new BadRequestError(joinedValidationMessages(credentialIssues, " "));
      }
    }

    const repostSettings = await resolvePostRepostSettings(userId, validated.repost);
    const firstCommentSettings = normalizeFirstCommentSettings(validated.firstComment);

    // Serialize the quota check and insert for this user. The in-transaction
    // idempotency check ensures a concurrent replay returns the winner even
    // when the first request consumed the final quota slot.
    log.debug("Creating post record in database");
    let post;
    try {
      const creation = await prisma.$transaction(
        async (tx) => {
          await lockUserForQuota(tx, userId);

          if (validated.idempotencyKey) {
            const existing = await tx.post.findUnique({
              where: { userId_idempotencyKey: { userId, idempotencyKey: validated.idempotencyKey } },
              select: { id: true },
            });
            if (existing) {
              return { replayedPostId: existing.id } as const;
            }
          }

          await assertCanCreatePost(userId, tx, {
            action: `create_${postingMode}_post`,
            socialAccounts: toBillingSocialAccounts(validation.accounts),
            threadSegments: longestThreadLength(validated.accountIds, validated.thread, validated.accountOverrides),
            isDraft: postingMode === "draft",
          });
          const createdPost = await repository.createPost(
            {
              message: validated.message,
              recycledFromId: plan.root,
              repeatRule: validated.repeatRule,
              accountIds: validated.accountIds,
              media: mediaFiles,
              scheduledFor,
              status: postingMode === "now" ? "pending" : postingMode === "schedule" ? "scheduled" : "draft",
              accountOptions: validated.accountOptions,
              accountOverrides: validated.accountOverrides,
              repostEnabled: repostSettings.enabled,
              repostDelayHours: repostSettings.delayHours,
              repostStatus: "not_applicable",
              repostDueAt: null,
              firstCommentEnabled: firstCommentSettings.enabled,
              firstCommentText: firstCommentSettings.enabled ? firstCommentSettings.text.trim() : null,
              firstCommentDelayMinutes: firstCommentSettings.delayMinutes,
              firstCommentStatus: "not_applicable",
              firstCommentDueAt: null,
              thread: validated.thread,
              quotePostId: validated.quotePostId,
              ...(categoryId ? { categoryId } : {}),
              ...(accountSchedules.length > 0 ? { accountSchedules } : {}),
              idempotencyKey: validated.idempotencyKey,
              utm,
            },
            userId,
            tx,
          );
          if (plan.dates.length > 0)
            await scheduleRepeats(
              tx,
              repository,
              userId,
              createdPost,
              plan.dates,
              toBillingSocialAccounts(validation.accounts),
            );
          return { post: createdPost } as const;
        },
        plan.dates.length > 0 ? { timeout: 30_000 } : undefined,
      );

      if ("replayedPostId" in creation) {
        const replayedPostId = creation.replayedPostId!;
        const existingPost = await repository.getPostById(replayedPostId, external);
        log.info({ postId: replayedPostId }, "Idempotency key replay after quota lock");
        return NextResponse.json(
          {
            post: existingPost,
            replayed: true,
            warnings: scheduleWarnings,
          },
          { status: 200 },
        );
      }

      post = creation.post;
      if (postInterface === "web" && req.headers?.get("X-SimplePost-Preview")) {
        await linkPreviewPost(req.headers.get("X-SimplePost-Preview"), userId, post.id).catch(() => {
          log.warn("Preview association unavailable");
        });
      }
    } catch (createError) {
      // Concurrent request with the same idempotency key won the insert:
      // return the winner's post.
      if (
        validated.idempotencyKey &&
        createError instanceof Prisma.PrismaClientKnownRequestError &&
        createError.code === "P2002"
      ) {
        const existing = await prisma.post.findUnique({
          where: { userId_idempotencyKey: { userId, idempotencyKey: validated.idempotencyKey } },
          select: { id: true },
        });
        const existingPost = existing ? await repository.getPostById(existing.id, external) : null;
        log.info({ postId: existing?.id }, "Idempotency key replay (concurrent) - returning existing post");
        return NextResponse.json(
          {
            post: existingPost,
            replayed: true,
            warnings: scheduleWarnings,
          },
          { status: 200 },
        );
      }
      throw createError;
    }
    log.info({ postId: post.id }, "Post created");
    await recordPostStep(userId, postStepForMode(postingMode), postInterface);

    // If posting now, actually post to the platforms
    if (postingMode === "now") {
      log.info({ postId: post.id }, "Starting platform posting (immediate mode)");
      let postStateSaved = false;
      try {
        const quoteTargets = quoteSource ? buildQuoteTargets(quoteSource, validation.accounts) : undefined;
        const results = await postToAccounts(
          userId,
          tagged.message,
          mediaFiles,
          validated.accountIds,
          validated.accountOptions,
          tagged.accountOverrides,
          tagged.thread,
          quoteTargets,
          onPostingResult,
          { postId: post.id, source: "api" },
        );
        const summary = getPostingSummary(results);

        log.info(
          {
            successCount: summary.successCount,
            failureCount: summary.failureCount,
            overallSuccess: summary.overallSuccess,
          },
          "Posting results",
        );

        const threadResultsByAccount: Record<string, ThreadSegmentResult[]> = {};
        for (const r of results) {
          if (r.threadResults) threadResultsByAccount[r.accountId] = r.threadResults;
        }
        const hasThreadResults = Object.keys(threadResultsByAccount).length > 0;

        const accountResults = sanitizeForJson(toAccountResultsMap(results)) as AccountResultsMap;

        // Update post status based on results
        const deferred = await deferPostRetry(
          post.id,
          results,
          accountResults,
          threadResultsByAccount,
          false,
          undefined,
          { report: { userId, source: "api", accounts: validation.accounts } },
        );
        if (deferred) {
          postStateSaved = true;
          // Keep the original queued for a safe retry, preserving successful targets.
        } else if (summary.overallSuccess) {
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
          log.debug({ postId: post.id }, "Updating post status to published");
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
          postStateSaved = true;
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
          after(() =>
            dispatchPostWebhooks(userId, "post.published", {
              id: post.id,
              status: "published",
              message: validated.message,
              publishedAt: publishedAt.toISOString(),
              accountResults,
            }),
          );
        } else {
          log.debug({ postId: post.id }, "Updating post status to failed");
          // Collect error details from failed platforms
          const failedResults = results.filter((r) => !r.success);
          const errorMessage =
            failedResults.length === 1
              ? failedResults[0].message || failedResults[0].error || "Unknown error"
              : `Failed on ${failedResults.length} platform(s)`;
          const errorDetails = sanitizeForJson({
            failedPlatforms: failedResults.map((r) => ({
              accountId: r.accountId,
              platform: r.platform,
              error: r.error,
              message: r.message,
              details: r.details,
              threadResults: r.threadResults,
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
          postStateSaved = true;
          // An unresolved platform outcome is not a confirmed failure.
          if (!failedResults.some((result) => result.error === "PUBLISH_OUTCOME_UNKNOWN")) {
            after(() =>
              dispatchPostWebhooks(userId, "post.failed", {
                id: post.id,
                status: "failed",
                message: validated.message,
                errorMessage,
                accountResults,
              }),
            );
          }
        }

        const updatedPost = await repository.getPostById(post.id, external);
        const durationMs = Date.now() - startTime;
        log.info({ postId: post.id, durationMs }, "Request completed successfully");

        const sanitizedResults = results.map((result) => sanitizePostingResult(result));

        return NextResponse.json(
          {
            post: updatedPost,
            postingResults: sanitizedResults,
            summary,
          },
          { status: 201 },
        );
      } catch (postingError) {
        log.error({ err: serializeError(postingError), postId: post.id }, "Error during platform posting");
        const message = serverMessage("Publishing could not be confirmed. Check Posts before retrying.");
        // Response or notification bookkeeping can fail after the post state was saved.
        if (postStateSaved) throw new ApiError(message, 500);
        const errorMessage = canonicalMessage(message);
        await repository.updatePost(post.id, {
          status: "failed",
          errorMessage,
          errorDetails: null,
          repostDueAt: null,
          repostStatus: "not_applicable",
          firstCommentDueAt: null,
          firstCommentStatus: "not_applicable",
        });
        throw new ApiError(message, 500);
      }
    }

    const durationMs = Date.now() - startTime;
    log.info({ postId: post.id, durationMs, postingMode }, "Post created successfully");
    return NextResponse.json({ post, warnings: scheduleWarnings }, { status: 201 });
  } catch (error) {
    if (measurementUserId)
      await recordFunnelEvent(measurementUserId, "post_create_rejected", {
        properties: { reason: measurementFailure(error) },
      });
    return handleApiError(error, req);
  }
}
