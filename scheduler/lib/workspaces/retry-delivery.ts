import { Prisma } from "@prisma/client";

import { serverMessage } from "@/lib/i18n/server";
import { publishWorkspacePostNow } from "@/lib/posting/scheduled-dispatcher";
import { getTikTokPostRecovery } from "@/lib/posting/tiktok-recovery";
import { prisma } from "@/lib/prisma";
import { ConflictError, NotFoundError } from "@/lib/utils/errors";
import type { SocialPost } from "@/types";

import { authorize, lockWorkspace, membership } from "./access";
import { recordEvent } from "./posts";

import type { Actor } from "./contracts";

/**
 * Sends the approved version again to the accounts that failed. The dispatcher
 * skips accounts that already published, and its checkpoints refuse an account
 * whose previous outcome is unknown, so nothing is posted twice.
 */
export async function retryDelivery(actor: Actor, workspaceId: string, postId: string, reviewId: string) {
  const deliveryId = await prisma.$transaction(async (tx) => {
    await lockWorkspace(tx, workspaceId);
    // Publishes immediately, so it needs the same permission as Post Now.
    authorize(await membership(tx, workspaceId, actor.id), "approve");
    const post = await tx.teamPost.findFirst({ where: { id: postId, workspaceId } });
    if (!post) throw new NotFoundError(serverMessage("Post not found"));
    if (post.currentReviewId !== reviewId)
      throw new ConflictError(serverMessage("This post changed. Reload it before continuing."));
    const delivery = await tx.post.findFirst({
      where: { workspaceReviewId: reviewId, status: "failed" },
    });
    const changed = () =>
      new ConflictError(serverMessage("This post changed or is publishing. Reload it before trying again."));
    if (!delivery) throw changed();
    const claimed = await tx.post.updateMany({
      where: { id: delivery.id, status: "failed", updatedAt: delivery.updatedAt },
      data: {
        status: "scheduled",
        errorMessage: null,
        errorDetails: Prisma.DbNull,
        tiktokRetryApproved: Boolean(
          getTikTokPostRecovery(delivery as Pick<SocialPost, "status" | "errorDetails" | "accountResults">),
        ),
      },
    });
    if (claimed.count === 0) throw changed();
    await recordEvent(tx, postId, actor, "retried", "", reviewId);
    return delivery.id;
  });
  await publishWorkspacePostNow(deliveryId, reviewId);
}
