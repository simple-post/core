import { normalizePlatformId } from "@/components/visual/platforms";
import { hasFeature } from "@/lib/features";
import { serverMessage } from "@/lib/i18n/server";
import { prisma } from "@/lib/prisma";
import { ConflictError, ForbiddenError, NotFoundError } from "@/lib/utils/errors";

import type { Tx } from "./access";
import type { Snapshot } from "./contracts";

/** Resolve ownership from membership on the server, never from client-supplied account IDs. */
export async function workspaceConnections(userId: string, workspaceId: string | null, write = false) {
  if (!workspaceId) return { userId, workspaceId: null, canManage: true, canEdit: true };
  if (!(await hasFeature(userId, "TEAM_WORKSPACES"))) throw new NotFoundError(serverMessage("Workspace not found"));
  const member = await prisma.teamMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: { role: true, workspace: { select: { creatorId: true } } },
  });
  if (!member) throw new NotFoundError(serverMessage("Workspace not found"));
  const canManage = member.role === "Admin" && member.workspace.creatorId === userId;
  if (write && !canManage) throw new ForbiddenError(serverMessage("Only the workspace owner can manage connections"));
  return {
    userId: member.workspace.creatorId,
    workspaceId,
    canManage,
    canEdit: ["Admin", "Editor"].includes(member.role),
  };
}

export async function requireWorkspaceDestinations(tx: Tx, workspaceId: string, ownerId: string, snapshot: Snapshot) {
  if (Date.parse(snapshot.plannedAt) <= Date.now())
    throw new ConflictError(serverMessage("Choose a future publication time before continuing."));
  const destinations = [];
  for (const variant of snapshot.variants) {
    if (!variant.accountId || !variant.destination)
      throw new ConflictError(serverMessage("Choose a connected workspace account for every platform in this post."));
    // Keep a disconnect or identity change from racing the review or delivery write.
    const [account] = await tx.$queryRaw<{ id: string; platform: string }[]>`
      SELECT id, platform FROM "connected_account"
      WHERE id = ${variant.accountId} AND "workspaceId" = ${workspaceId} AND "userId" = ${ownerId}
        AND "platformAccountId" = ${variant.destination.platformAccountId}
      FOR SHARE
    `;
    if (!account || normalizePlatformId(account.platform) !== variant.platform)
      throw new ConflictError(
        serverMessage("A selected account is unavailable. Choose an account connected to this workspace."),
      );
    destinations.push({ variant, accountId: account.id });
  }
  return destinations;
}
