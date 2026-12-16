import { hostedConfig } from "../../hosted-config/runtime";
import { randomUUID } from "node:crypto";

import { listUserUploadKeys } from "@simple-post/sdk";

import { revokeAppleTokens } from "@/lib/auth/native-apple";
import { isTestUserEmail } from "@/lib/auth/test-users";
import { getStripe, isMissingStripeResourceError } from "@/lib/billing/stripe";
import { lockUserForQuota } from "@/lib/billing/subscriptions";
import { prisma } from "@/lib/prisma";
import { sendEmail } from "@/lib/resend";
import { ConflictError, ForbiddenError } from "@/lib/utils/errors";
import { queueStorageDeletion } from "@/lib/utils/storage-lifecycle";
import { lockWorkspace } from "@/lib/workspaces/access";

import type { Prisma } from "@prisma/client";

const userSelection = {
  mediaOwnerId: true,
  id: true,
  email: true,
  stripeCustomerId: true,
  personalWorkspaceLogo: true,
  accounts: { where: { providerId: "apple" }, select: { refreshToken: true, accessToken: true } },
} satisfies Prisma.UserSelect;

const deletedActor = "deleted-account";
type DeletionUser = Prisma.UserGetPayload<{ select: typeof userSelection }>;

async function ensurePublishingIdle(db: Prisma.TransactionClient, userId: string) {
  const active = await db.post.findFirst({
    where: { userId, OR: [{ status: "pending" }, { repostStatus: "pending" }] },
    select: { id: true },
  });
  if (active) throw new ConflictError("Publishing is still in progress. Try again when it finishes.");
}

async function stopStripeBilling(customer: string | null) {
  if (!customer) return;
  const stripe = getStripe();
  try {
    for await (const checkout of stripe.checkout.sessions.list({ customer, status: "open" })) {
      await stripe.checkout.sessions.expire(checkout.id);
    }
    for await (const subscription of stripe.subscriptions.list({ customer, status: "all" })) {
      if (subscription.status !== "canceled" && subscription.status !== "incomplete_expired") {
        await stripe.subscriptions.cancel(subscription.id);
      }
    }
  } catch (error) {
    if (!isMissingStripeResourceError(error, "customer")) throw error;
  }
}

async function purgeAccount(id: string, leaseToken: string, processed: DeletionUser, uploads: string[]) {
  const userId = processed.id;
  await prisma.$transaction(
    async (tx) => {
      const lease = await tx.accountDeletionRequest.updateMany({
        where: { id, leaseToken, purgedAt: null },
        data: { purgedAt: new Date() },
      });
      if (lease.count !== 1) throw new ConflictError("Another operator is processing this request.");

      await lockUserForQuota(tx, userId);
      const workspaces = await tx.teamWorkspace.findMany({
        where: { OR: [{ creatorId: userId }, { members: { some: { userId } } }] },
        select: { id: true },
        orderBy: { id: "asc" },
      });
      for (const workspace of workspaces) await lockWorkspace(tx, workspace.id);
      await ensurePublishingIdle(tx, userId);
      const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: userSelection });
      if (isTestUserEmail(user.email))
        throw new ForbiddenError("The shared App Review account is reserved for testing.");
      if (
        user.stripeCustomerId !== processed.stripeCustomerId ||
        user.accounts.length !== processed.accounts.length ||
        user.accounts.some(
          (account) =>
            !processed.accounts.some(
              (revoked) =>
                (account.refreshToken ?? account.accessToken) === (revoked.refreshToken ?? revoked.accessToken),
            ),
        )
      )
        throw new ConflictError("Account credentials changed during deletion. Retry this request.");
      await tx.accountDeletionRequest.update({ where: { id }, data: { recipient: user.email } });

      const [posts, editors] = await Promise.all([
        tx.post.findMany({
          where: { userId },
          select: { storageOwnerId: true, media: true, thread: true, accountOptions: true, accountOverrides: true },
        }),
        tx.postEditorSession.findMany({ where: { userId }, select: { payload: true, proposal: true } }),
      ]);
      await queueStorageDeletion(tx, userId, [user.personalWorkspaceLogo, editors]);
      for (const post of posts) {
        await queueStorageDeletion(tx, post.storageOwnerId || userId, post);
      }
      const dueAt = new Date(Date.now() + 24 * 60 * 60_000);
      for (let offset = 0; offset < uploads.length; offset += 1000) {
        await tx.storageDeletion.createMany({
          data: uploads.slice(offset, offset + 1000).map((key) => ({ key, userId, dueAt })),
          skipDuplicates: true,
        });
      }

      // Keep ownership, review outcomes and other members’ content in their workspaces.
      await tx.teamPost.updateMany({
        where: { ownerId: userId },
        data: { ownerId: null, revision: { increment: 1 } },
      });
      await tx.teamReview.updateMany({ where: { requestedBy: userId }, data: { requestedBy: deletedActor } });
      await tx.teamReview.updateMany({ where: { decidedBy: userId }, data: { decidedBy: null } });
      await tx.teamEvent.updateMany({
        where: { actorId: userId },
        data: { actorId: deletedActor, actorName: "Deleted account", body: "" },
      });
      await tx.teamInvite.deleteMany({ where: { email: { equals: user.email, mode: "insensitive" } } });

      await tx.$executeRaw`DELETE FROM "publish_attempt" WHERE "postId" IN (SELECT id FROM "post" WHERE "userId" = ${userId}) OR "accountId" IN (SELECT id FROM "connected_account" WHERE "userId" = ${userId})`;
      await tx.$executeRaw`DELETE FROM "publish_checkpoint" WHERE "postId" IN (SELECT id FROM "post" WHERE "userId" = ${userId}) OR "accountId" IN (SELECT id FROM "connected_account" WHERE "userId" = ${userId})`;
      await tx.$executeRaw`DELETE FROM "tiktok_upload_init_attempt" WHERE "accountId" IN (SELECT id FROM "connected_account" WHERE "userId" = ${userId})`;
      await tx.$executeRaw`DELETE FROM "tiktok_upload_pause" WHERE "accountId" IN (SELECT id FROM "connected_account" WHERE "userId" = ${userId})`;
      await tx.mcpAuthorizationCode.deleteMany({ where: { userId } });
      await tx.verification.deleteMany({ where: { identifier: { endsWith: `-${user.email}` } } });
      await tx.post.deleteMany({ where: { userId } });
      await tx.post.updateMany({
        where: { workspaceReview: { post: { workspace: { creatorId: userId } } } },
        data: { workspaceReviewId: null },
      });
      await tx.user.delete({ where: { id: userId } });
    },
    { timeout: 60_000 },
  );
}

export async function processAccountDeletion(id: string) {
  const deletion = await prisma.accountDeletionRequest.findUnique({
    where: { id },
    include: { user: { select: userSelection } },
  });
  if (!deletion || deletion.completedAt) return;
  if (deletion.user && isTestUserEmail(deletion.user.email)) {
    throw new ForbiddenError("The shared App Review account is reserved for testing.");
  }

  const now = new Date();
  const leaseToken = randomUUID();
  const claim = await prisma.accountDeletionRequest.updateMany({
    where: { id, completedAt: null, OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] },
    data: { startedAt: deletion.startedAt ?? now, leaseToken, leaseUntil: new Date(+now + 15 * 60_000) },
  });
  if (!claim.count) throw new ConflictError("Another operator is processing this request.");

  try {
    if (deletion.user && !deletion.purgedAt) {
      await ensurePublishingIdle(prisma, deletion.user.id);
      const uploads = hostedConfig.S3_STORAGE_BUCKET ? await listUserUploadKeys(deletion.user.id) : [];
      if (deletion.user.mediaOwnerId) {
        const { removeLibrary } = await import("@/lib/media-library/service");
        await removeLibrary(deletion.user.id);
      }
      await stopStripeBilling(deletion.user.stripeCustomerId);
      await revokeAppleTokens(deletion.user.accounts);
      await purgeAccount(id, leaseToken, deletion.user, uploads);
    }

    const { recipient } = await prisma.accountDeletionRequest.findUniqueOrThrow({ where: { id, leaseToken } });
    if (recipient) {
      const notice =
        "Your SimplePost account was deleted. Associated uploads are removed by our storage cleanup. We may retain records as required by law.";
      await sendEmail(
        recipient,
        "Your SimplePost account was deleted",
        `<p>${notice}</p>`,
        notice,
        `account-deletion/${id}`,
      );
    }
    await prisma.accountDeletionRequest.updateMany({
      where: { id, leaseToken },
      data: { recipient: null, completedAt: new Date() },
    });
  } finally {
    await prisma.accountDeletionRequest.updateMany({
      where: { id, leaseToken },
      data: { leaseToken: null, leaseUntil: null },
    });
  }
}
