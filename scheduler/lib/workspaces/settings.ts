import { serverMessage } from "@/lib/i18n/server";
import { BadRequestError, ConflictError, NotFoundError } from "@/lib/utils/errors";

import { normalizeWorkspaceLogo } from "./logo";
import { transferWorkspaceOwnership } from "./ownership";
import { saveWorkflow } from "./workflow";

import type { Tx } from "./access";
import type { WorkspaceCommand } from "./contracts";

type Settings = Extract<
  WorkspaceCommand,
  {
    action:
      | "settings"
      | "member"
      | "invite"
      | "resendInvite"
      | "workflow"
      | "revoke"
      | "remove"
      | "state"
      | "deleteState"
      | "removeFile";
  }
>;
export async function changeSettings(tx: Tx, workspaceId: string, cmd: Settings, successor?: string) {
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
    case "workflow": {
      return saveWorkflow(tx, workspaceId, cmd);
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
      const target = await tx.teamMember.findUnique({ where, select: { role: true } });
      if (!target) throw new NotFoundError(serverMessage("Member not found"));
      if (cmd.action === "member") {
        if (cmd.userId === workspace.creatorId && cmd.role !== "Admin")
          throw new BadRequestError(serverMessage("Remove the workspace owner to hand ownership to another admin."));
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
      return tx.teamMember.delete({ where });
    }
    case "state":
    case "deleteState": {
      const current = cmd.stateId
        ? await tx.teamState.findUnique({ where: { workspaceId_id: { workspaceId, id: cmd.stateId } } })
        : null;
      if (cmd.stateId && !current) throw new NotFoundError(serverMessage("State not found"));
      if (cmd.action === "deleteState") {
        if (current?.kind !== "custom" || (await tx.teamPost.count({ where: { workspaceId, stateId: cmd.stateId } })))
          throw new ConflictError(serverMessage("Only unused custom states can be removed"));
        return tx.teamState.delete({ where: { id: cmd.stateId } });
      }
      if (current?.kind === "approved" || cmd.name.toLowerCase() === "approved")
        throw new BadRequestError(serverMessage("Approved is the protected final state"));
      if (
        await tx.teamState.findFirst({
          where: {
            workspaceId,
            name: { equals: cmd.name, mode: "insensitive" },
            NOT: current ? { id: current.id } : undefined,
          },
        })
      )
        throw new ConflictError(serverMessage("State name already in use"));
      return current
        ? tx.teamState.update({
            where: { id: current.id },
            data: { name: cmd.name, position: current.kind === "custom" ? cmd.position : current.position },
          })
        : tx.teamState.create({ data: { workspaceId, name: cmd.name, kind: "custom", position: cmd.position } });
    }
  }
}
