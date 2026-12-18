import { PostsModel } from "@/lib/db";
import { serverMessage } from "@/lib/i18n/server";
import { joinedValidationMessages } from "@/lib/i18n/validation-display";
import { getCredentialIssuesForPublishTime } from "@/lib/oauth/credential-health";
import { prisma } from "@/lib/prisma";
import { validateQuoteSource } from "@/lib/quote/source";
import { BadRequestError, ConflictError, NotFoundError } from "@/lib/utils/errors";
import { getScheduledForValueError } from "@/lib/validations/scheduled-time";

import { withoutFailedAccountResults } from "./account-schedules";
import { getTikTokPostRecovery } from "./tiktok-recovery";

/** A timing-only recovery. Content, media, checkpoints, quotas and successful destinations stay intact. */
export async function scheduleTikTokRetry(
  userId: string,
  postId: string,
  scheduledForValue: string,
  expectedUpdatedAt?: string,
) {
  const error = getScheduledForValueError(scheduledForValue);
  if (error) throw new BadRequestError(serverMessage(error), "INVALID_SCHEDULED_TIME");
  const scheduledFor = new Date(scheduledForValue);
  const repository = new PostsModel(userId);
  const post = await repository.getPostById(postId);
  if (!post) throw new NotFoundError(serverMessage("Post not found"));
  if (expectedUpdatedAt && post.updatedAt.toISOString() !== expectedUpdatedAt)
    throw new ConflictError(serverMessage("This post changed. Reload it before scheduling a retry."));
  const recovery = getTikTokPostRecovery(post);
  if (!recovery)
    throw new BadRequestError(
      serverMessage("This post does not have a recoverable TikTok failure. Inspect its results before retrying."),
    );
  const failedIds = post.accountIds.filter((id) => !post.accountResults?.[id]?.success);
  const issues = await getCredentialIssuesForPublishTime({ userId, accountIds: failedIds, publishAt: scheduledFor });
  if (issues.length > 0) throw new BadRequestError(joinedValidationMessages(issues, " "));
  await validateQuoteSource({
    userId,
    quotePostId: post.quotePostId ?? undefined,
    currentPostId: post.id,
    postingMode: "schedule",
    scheduledFor,
  });
  return prisma.$transaction(async (tx) => {
    const checkpoints = await tx.publishCheckpoint.findMany({ where: { postId } });
    for (const id of failedIds) {
      const pending = checkpoints.filter((checkpoint) => checkpoint.accountId === id);
      // A paused, never-attempted target has no checkpoint. An uncertain or
      // started operation must still be reconciled before any resubmission.
      if (
        pending.some((checkpoint) => !["failed", "succeeded"].includes(checkpoint.state)) ||
        (post.status === "failed" && pending.length === 0)
      )
        throw new BadRequestError(
          serverMessage("The previous upload outcome is uncertain. Reconcile it before retrying."),
        );
    }
    // A staggered post retries its failed accounts at the new time: their
    // failure entries are cleared (successes kept) so they are due again.
    const staggered = (post.accountSchedules?.length ?? 0) > 0;
    const updated = await repository.updatePost(
      postId,
      {
        status: "scheduled",
        tiktokRetryApproved: true,
        scheduledFor,
        errorMessage: "Another TikTok attempt is scheduled. Acceptance is not guaranteed.",
        ...(staggered
          ? {
              accountResults: withoutFailedAccountResults(post.accountResults),
              accountSchedules: post.accountSchedules!.map((row) =>
                failedIds.includes(row.accountId) ? { accountId: row.accountId, scheduledFor } : row,
              ),
            }
          : {}),
      },
      { status: post.status, updatedAt: post.updatedAt },
      tx,
    );
    return updated;
  });
}
