import { serverMessage } from "@/lib/i18n/server";
import { ConflictError } from "@/lib/utils/errors";
import { queueStorageDeletion } from "@/lib/utils/storage-lifecycle";

import { reachedNoPlatform } from "./delivery-outcome";

import type { Tx } from "./access";

// Caller holds the billing and workspace locks. Never race a publishing worker.
export async function removeDeliveries(tx: Tx, workspaceId: string, ownerId: string, postId?: string) {
  const deliveries = await tx.post.findMany({
    where: {
      userId: ownerId,
      OR: [
        { workspaceReview: { post: { workspaceId, id: postId } } },
        ...(postId ? [] : [{ accounts: { some: { workspaceId }, every: { workspaceId } } }]),
      ],
    },
    include: { media: true },
  });
  for (const item of deliveries) {
    const removable =
      item.status === "scheduled" ||
      (item.status === "failed" &&
        reachedNoPlatform(
          item.accountResults,
          await tx.publishCheckpoint.findMany({ where: { postId: item.id }, select: { state: true } }),
        ));
    if (postId && !removable) throw new ConflictError(serverMessage("This delivery is no longer scheduled."));
    const result = await tx.post.deleteMany({
      where: {
        id: item.id,
        userId: ownerId,
        updatedAt: item.updatedAt,
        status: { not: "pending" },
        repostStatus: { not: "pending" },
      },
    });
    if (!result.count)
      throw new ConflictError(serverMessage("This post changed or is publishing. Reload it before trying again."));
    await queueStorageDeletion(tx, item.storageOwnerId || ownerId, item);
  }
}
