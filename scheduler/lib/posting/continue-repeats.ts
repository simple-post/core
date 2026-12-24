import { Prisma } from "@prisma/client";

import { lockUserForQuota, toBillingSocialAccounts } from "@/lib/billing/subscriptions";
import { PostsModel } from "@/lib/db";
import { createLogger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { snapshotSchema } from "@/lib/workspaces/contracts";
import { isGuest } from "@/lib/workspaces/guests";
import { runCommand } from "@/lib/workspaces/posts";
import { release } from "@/lib/workspaces/release";

import { requireRecycling, scheduleRepeats } from "./recycling";
import { nextRepeat, remainingRule, repeatRuleSchema } from "./repeat-dates";

const log = createLogger("repeat-scheduler");

// The published row is the durable work item. Clearing its rule and inserting
// the successor commit together, so two dispatchers cannot extend it twice.
async function advance(id: string, userId: string, now: Date) {
  const delivery = await prisma.$transaction(async (tx) => {
    await lockUserForQuota(tx, userId);
    const source = await tx.post.findFirst({
      where: { id, userId, status: "published", repeatRule: { not: Prisma.DbNull } },
      include: {
        workspaceReview: { include: { post: { include: { workspace: { select: { creatorId: true } } } } } },
        accounts: { select: { id: true, platform: true, platformAccountId: true, workspaceId: true } },
      },
    });
    if (!source?.scheduledFor) return;
    await tx.post.update({ where: { id }, data: { repeatRule: Prisma.DbNull } });
    const review = source.workspaceReview;
    // A guest who approved a draft directly has no account to act with. Create
    // the next post for the workspace owner and ask for a decision again.
    const byGuest = !!review && isGuest(review.requestedBy);
    const requesterId = review?.requestedBy ?? userId;
    const actorId = byGuest ? review.post.workspace.creatorId : requesterId;
    await requireRecycling(actorId);
    const rule = repeatRuleSchema.parse(source.repeatRule);
    const repository = new PostsModel(userId);
    const post = review ? null : await repository.getPostById(id, false, tx);
    const first = post?.accountSchedules?.length
      ? new Date(Math.min(...post.accountSchedules.map((row) => row.scheduledFor.getTime())))
      : source.scheduledFor;
    let next = nextRepeat(first, rule);
    let remaining = remainingRule(rule);
    // A paused queue or an outage must never cause a burst of missed posts.
    while (next && next <= now) {
      next = nextRepeat(next, remaining);
      remaining = remainingRule(remaining);
    }
    if (!next) return;
    const repeatRule = nextRepeat(next, remaining) ? remaining : null;
    if (review) {
      if (review.post.currentReviewId !== review.id || review.outcome !== "approved") return;
      const workspaceId = review.post.workspaceId;
      const actor = await tx.user.findUniqueOrThrow({
        where: { id: actorId },
        select: { id: true, email: true, emailVerified: true, name: true },
      });
      const content = snapshotSchema.parse(review.snapshot);
      const saved = await runCommand(
        actor,
        workspaceId,
        {
          ...content,
          action: "createPost",
          plannedAt: next.toISOString(),
          repeatRule,
          ownerId: review.post.ownerId,
          dueAt: null,
        },
        { transaction: tx },
      );
      if (!saved || !("revision" in saved)) throw new Error("Missing recurring workspace post");
      // Requests submitted for review must get a fresh decision every time.
      const direct = !byGuest && review.requestedBy === review.decidedBy;
      const result = await runCommand(
        actor,
        workspaceId,
        { action: direct ? "approve" : "submit", postId: saved.id, revision: saved.revision },
        { transaction: tx },
      );
      if (!result || !("id" in result) || !result.id) throw new Error("Missing recurring workspace review");
      if (direct) return { actor, workspaceId, postId: saved.id, reviewId: result.id };
      return;
    }
    if (!post || source.accounts.length === 0 || source.accounts.some((a) => a.workspaceId)) return;
    await scheduleRepeats(
      tx,
      repository,
      userId,
      { ...post, accountIds: source.accounts.map((account) => account.id), scheduledFor: first },
      [next],
      toBillingSocialAccounts(source.accounts),
      repeatRule,
    );
  });
  if (delivery) await release(delivery.actor, delivery.workspaceId, delivery.postId, delivery.reviewId);
}

export async function continueRepeats() {
  const pending = await prisma.post.findMany({
    where: { status: "published", repeatRule: { not: Prisma.DbNull } },
    select: { id: true, userId: true },
    orderBy: { updatedAt: "asc" },
    take: 25,
  });
  for (const { id, userId } of pending) {
    try {
      await advance(id, userId, new Date());
    } catch (error) {
      log.error({ error, postId: id }, "Could not extend repeating post");
      // Rotate blocked schedules to the back of the queue.
      await prisma.post.updateMany({
        where: { id, repeatRule: { not: Prisma.DbNull } },
        data: { updatedAt: new Date() },
      });
    }
  }
}
