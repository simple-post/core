import { checkTeam, occupiesSeat } from "@/lib/billing/capacity";
import { pricingEnabled } from "@/lib/billing/plans";
import { serverMessage } from "@/lib/i18n/server";
import { BadRequestError, ConflictError, NotFoundError } from "@/lib/utils/errors";

import { normalizeWorkspaceLogo } from "./logo";
import { transferWorkspaceOwnership } from "./ownership";
import { removeDeliveries } from "./remove-deliveries";

import type { Tx } from "./access";
import type { WorkspaceCommand } from "./contracts";

type Settings = Extract<
  WorkspaceCommand,
  {
    action: "settings" | "member" | "invite" | "resendInvite" | "deleteWorkspace" | "revoke" | "remove" | "removeFile";
  }
>;
export async function changeSettings(
  tx: Tx,
  workspaceId: string,
  cmd: Settings,
  inviterEmail: string,
  successor?: string,
) {
  const workspace = await tx.teamWorkspace.findUniqueOrThrow({ where: { id: workspaceId } });
  switch (cmd.action) {
    case "settings": {
      return tx.teamWorkspace.update({
        where: { id: workspaceId },
        data: {
          name: cmd.name,
          icon: cmd.icon,
          description: cmd.description,
          color: cmd.color,
          logo: await normalizeWorkspaceLogo(cmd.logo),
        },
      });
    }
    case "deleteWorkspace": {
      if (workspace.name !== cmd.name) throw new ConflictError(serverMessage("Workspace not found"));
      await removeDeliveries(tx, workspaceId, workspace.creatorId);
      return tx.teamWorkspace.delete({ where: { id: workspaceId } });
    }
    case "removeFile": {
      // The caller holds the same workspace lock as edits and review creation.
      const [post, review] = await Promise.all([
        tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM "TeamPost" WHERE "workspaceId" = ${workspaceId}
          AND (
            jsonb_path_exists(variants, '$[*].**.fileIds[*] ? (@ == $id)', jsonb_build_object('id', ${cmd.fileId}::text))
            OR variants @> jsonb_build_array(jsonb_build_object('thumbnailFileId', ${cmd.fileId}::text))
          )
          LIMIT 1
        `,
        tx.$queryRaw<{ id: string }[]>`
          SELECT review.id FROM "TeamReview" review JOIN "TeamPost" post ON post.id = review."postId"
          WHERE post."workspaceId" = ${workspaceId}
          AND (
            jsonb_path_exists(review.snapshot->'variants', '$[*].**.fileIds[*] ? (@ == $id)', jsonb_build_object('id', ${cmd.fileId}::text))
            OR (review.snapshot->'variants') @> jsonb_build_array(jsonb_build_object('thumbnailFileId', ${cmd.fileId}::text))
          )
          LIMIT 1
        `,
      ]);
      if (post.length > 0 || review.length > 0)
        throw new ConflictError(serverMessage("This file belongs to a post or a retained review version"));
      return tx.teamFile.deleteMany({ where: { workspaceId, id: cmd.fileId } });
    }
    case "invite": {
      if (
        await tx.teamMember.findFirst({
          where: { workspaceId, user: { email: { equals: cmd.email, mode: "insensitive" } } },
        })
      )
        throw new ConflictError(serverMessage("Already a member"));
      if (pricingEnabled()) {
        const user = await tx.user.findFirst({
          where: { email: { equals: cmd.email, mode: "insensitive" } },
          select: { id: true },
        });
        await checkTeam(tx, workspace.creatorId, { member: user?.id ?? null, role: cmd.role, approver: cmd.approver });
      }
      const previous = await tx.teamInvite.findUnique({
        where: { workspaceId_email: { workspaceId, email: cmd.email } },
      });
      if (
        previous &&
        previous.expiresAt > new Date() &&
        previous.role === cmd.role &&
        previous.approver === cmd.approver
      )
        return previous;
      if (previous) await tx.teamInvite.delete({ where: { id: previous.id } });
      return tx.teamInvite.create({
        data: {
          workspaceId,
          inviterEmail,
          email: cmd.email,
          role: cmd.role,
          approver: cmd.approver,
          expiresAt: new Date(Date.now() + 7 * 86_400_000),
        },
      });
    }
    case "resendInvite": {
      const invite = await tx.teamInvite.findFirst({
        where: { id: cmd.inviteId, workspaceId, expiresAt: { gt: new Date() } },
      });
      if (!invite) throw new NotFoundError(serverMessage("Invitation expired or unavailable"));
      return invite;
    }
    case "revoke": {
      return tx.teamInvite.deleteMany({ where: { workspaceId, id: cmd.inviteId } });
    }
    case "member":
    case "remove": {
      const where = { workspaceId_userId: { workspaceId, userId: cmd.userId } };
      const target = await tx.teamMember.findUnique({ where, select: { role: true, approver: true } });
      if (!target) throw new NotFoundError(serverMessage("Member not found"));
      if (cmd.action === "member") {
        if (cmd.userId === workspace.creatorId && cmd.role !== "Admin")
          throw new BadRequestError(serverMessage("Remove the workspace owner to hand ownership to another admin."));
        if (!occupiesSeat(target) && occupiesSeat(cmd))
          await checkTeam(tx, workspace.creatorId, { member: cmd.userId, role: cmd.role, approver: cmd.approver });
        return tx.teamMember.update({ where, data: { role: cmd.role, approver: cmd.approver } });
      }
      if (target.role === "Admin") {
        const remaining = await tx.teamMember.findFirst({
          where: { workspaceId, userId: { not: cmd.userId }, role: "Admin" },
          select: { userId: true },
        });
        if (!remaining) throw new ConflictError(serverMessage("Add another admin before removing the last admin."));
      }
      if (cmd.userId === workspace.creatorId) {
        const next =
          successor &&
          (await tx.teamMember.findFirst({
            where: { workspaceId, userId: successor, role: "Admin" },
            select: { userId: true },
          }));
        if (!next) throw new ConflictError(serverMessage("Workspace admins changed. Reload and try again."));
        await transferWorkspaceOwnership(tx, workspaceId, cmd.userId, next.userId);
      }
      await tx.teamPost.updateMany({
        where: { workspaceId, ownerId: cmd.userId },
        data: { ownerId: null, revision: { increment: 1 } },
      });
      const removed = await tx.teamMember.delete({ where });
      if (pricingEnabled() && cmd.userId === workspace.creatorId && successor) {
        const { getBillingStatus } = await import("@/lib/billing/subscriptions");
        const { assertFits } = await import("@/lib/billing/capacity");
        const status = await getBillingStatus(successor, tx);
        if (status.accessType !== "self_hosted") {
          if (!status.plan) throw new ConflictError("The new owner needs an active subscription.");
          await assertFits(successor, status, status.plan, tx, workspaceId);
        }
      }
      return removed;
    }
  }
}
