import { planAccountSchedules } from "@/lib/posting/account-schedules";
import { computeNextSlotTimes } from "@/lib/posting-slots/next-slot";
import { prisma } from "@/lib/prisma";
import type { SchedulingWorkspace } from "@/lib/scheduling/workspace-scope";
import { ValidationError } from "@/lib/utils/errors";

/**
 * When a category is resumed, overdue scheduled posts move to the next free
 * slots instead of all publishing at once. Posts that already have a future
 * time are left alone. A post with no free slot stays where it is. Slot times
 * are read in `timeZone`, falling back to the actor's stored preference.
 */
export async function reflowOverdueCategoryPosts(
  actorId: string,
  categoryId: string,
  workspace: SchedulingWorkspace,
  timeZone?: string,
): Promise<void> {
  const now = new Date();
  const posts = await prisma.post.findMany({
    where: {
      categoryId,
      status: "scheduled",
      ...(workspace.workspaceId
        ? { accounts: { some: { workspaceId: workspace.workspaceId } } }
        : { userId: workspace.ownerId }),
      OR: [{ scheduledFor: { lte: now } }, { accountSchedules: { some: { scheduledFor: { lte: now } } } }],
    },
    select: {
      id: true,
      accounts: { select: { id: true } },
    },
    orderBy: [{ scheduledFor: "asc" }, { id: "asc" }],
  });

  for (const post of posts) {
    const accountIds = post.accounts.map((account) => account.id);
    if (accountIds.length === 0) continue;
    let results;
    try {
      results = await computeNextSlotTimes({
        userId: actorId,
        workspaceId: workspace.workspaceId,
        categoryId,
        accountIds,
        timeZone,
        now,
        excludePostId: post.id,
      });
    } catch (error) {
      if (error instanceof ValidationError) continue;
      throw error;
    }
    const plan = planAccountSchedules({
      accountIds,
      requested: results.map((result) => ({ accountId: result.accountId, scheduledFor: result.scheduledFor })),
      now,
      mode: "schedule",
    });
    await prisma.$transaction([
      prisma.postAccountSchedule.deleteMany({ where: { postId: post.id } }),
      ...(plan.rows.length > 0
        ? [
            prisma.postAccountSchedule.createMany({
              data: plan.rows.map((row) => ({
                postId: post.id,
                accountId: row.accountId,
                scheduledFor: row.scheduledFor,
              })),
            }),
          ]
        : []),
      prisma.post.update({ where: { id: post.id }, data: { scheduledFor: plan.scheduledFor } }),
    ]);
  }
}
