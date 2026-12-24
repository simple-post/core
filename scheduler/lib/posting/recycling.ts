import { assertCanCreatePost, type BillingGateContext } from "@/lib/billing/subscriptions";
import type { PostsModel } from "@/lib/db";
import { hasFeature } from "@/lib/features";
import { serverMessage } from "@/lib/i18n/server";
import { personalPostScope } from "@/lib/native-posts/personal";
import { longestThreadLength } from "@/lib/posting/thread-length";
import { prisma } from "@/lib/prisma";
import { BadRequestError, ForbiddenError } from "@/lib/utils/errors";
import type { SocialPost } from "@/types";

import type { Prisma } from "@prisma/client";

export async function requireRecycling(userId: string) {
  if (!(await hasFeature(userId, "BIGBANG")))
    throw new ForbiddenError(serverMessage("Advanced scheduling is not enabled for this account."));
}

export async function recyclingPlan(
  userId: string,
  first: Date | null,
  input: { repeatRule?: unknown; repeatDates?: string[]; recycledFromId?: string },
) {
  const dates = (input.repeatDates ?? []).map((value) => new Date(value));
  let root: string | undefined;
  if (input.repeatRule || dates.length > 0 || input.recycledFromId) await requireRecycling(userId);
  if (
    (input.repeatRule && (!first || dates.length > 0)) ||
    (dates.length > 0 && (!first || dates.some((date, i) => !(date > (dates[i - 1] ?? first)))))
  ) {
    throw new BadRequestError(serverMessage("Choose repeat dates after the scheduled post in chronological order."));
  }
  if (input.recycledFromId) {
    const source = await prisma.post.findFirst({
      where: { ...personalPostScope, id: input.recycledFromId, userId, status: "published", workspaceReviewId: null },
      select: { id: true, recycledFromId: true },
    });
    if (!source) throw new BadRequestError(serverMessage("Post not found"));
    root = source.recycledFromId ?? source.id;
  }
  return { dates, root, last: dates.at(-1) ?? first };
}

// Use the validated snapshot, never copy delivery state or idempotency keys.
// Each insert sees the previous one's quota usage under the same user lock.
export async function scheduleRepeats(
  tx: Prisma.TransactionClient,
  repository: PostsModel,
  userId: string,
  post: SocialPost,
  dates: Date[],
  socialAccounts: BillingGateContext["socialAccounts"],
  repeatRule?: SocialPost["repeatRule"],
) {
  const {
    message,
    accountIds,
    media,
    accountOptions,
    accountOverrides,
    repostEnabled,
    repostDelayHours,
    thread,
    quotePostId,
  } = post;
  const source = await tx.post.findUniqueOrThrow({ where: { id: post.id, userId }, select: { recycledFromId: true } });
  for (const scheduledFor of dates) {
    await assertCanCreatePost(userId, tx, {
      action: "create_schedule_post",
      socialAccounts,
      threadSegments: longestThreadLength(accountIds, thread, accountOverrides),
      isDraft: false,
    });
    await repository.createPost(
      {
        message,
        accountIds,
        media,
        accountOptions,
        accountOverrides,
        repostEnabled,
        repostDelayHours,
        firstCommentEnabled: post.firstCommentEnabled,
        firstCommentText: post.firstCommentText,
        firstCommentDelayMinutes: post.firstCommentDelayMinutes,
        utm: post.utm,
        categoryId: post.categoryId ?? undefined,
        accountSchedules: post.accountSchedules?.map((row) => ({
          accountId: row.accountId,
          scheduledFor: new Date(scheduledFor.getTime() + row.scheduledFor.getTime() - post.scheduledFor!.getTime()),
        })),
        thread,
        quotePostId,
        scheduledFor,
        status: "scheduled",
        repeatRule,
        recycledFromId: source.recycledFromId ?? post.id,
      },
      userId,
      tx,
    );
  }
}
