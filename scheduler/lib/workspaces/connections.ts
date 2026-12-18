import { normalizePlatformId } from "@/components/visual/platforms";
import { getVerifiedInstagramProfileIds } from "@/lib/accounts/instagram-facebook";
import { hasFeature } from "@/lib/features";
import { serverMessage } from "@/lib/i18n/server";
import { prisma } from "@/lib/prisma";
import { decryptTokenMetadata } from "@/lib/security/connected-account-secrets";
import { ConflictError, ForbiddenError, NotFoundError } from "@/lib/utils/errors";

import type { Tx } from "./access";
import type { Snapshot } from "./contracts";
import type { Prisma } from "@prisma/client";

/** Resolve ownership from membership on the server, never from client-supplied account IDs. */
export async function workspaceConnections(
  userId: string,
  workspaceId: string | null,
  write: boolean | "connect" = false,
) {
  if (!workspaceId) return { userId, workspaceId: null, canEdit: true, canConnect: true, canManage: true };
  if (!(await hasFeature(userId, "TEAM_WORKSPACES"))) throw new NotFoundError(serverMessage("Workspace not found"));
  const member = await prisma.teamMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: { role: true, workspace: { select: { creatorId: true } } },
  });
  if (!member) throw new NotFoundError(serverMessage("Workspace not found"));
  const canConnect = member.role === "Admin";
  const canManage = canConnect && member.workspace.creatorId === userId;
  if (write === "connect" ? !canConnect : write && !canManage)
    throw new ForbiddenError(serverMessage("Your workspace permissions do not allow this action"));
  return { userId: member.workspace.creatorId, workspaceId, canConnect, canManage, canEdit: member.role !== "Viewer" };
}

export async function requireWorkspaceDestinations(tx: Tx, workspaceId: string, ownerId: string, snapshot: Snapshot) {
  if (snapshot.plannedAt && Date.parse(snapshot.plannedAt) <= Date.now())
    throw new ConflictError(serverMessage("Choose a future publication time before continuing."));
  const destinations = [];
  for (const variant of snapshot.variants) {
    if (!variant.accountId || !variant.destination)
      throw new ConflictError(serverMessage("Choose a connected workspace account for every platform in this post."));
    // Keep a disconnect or identity change from racing the review or delivery write.
    const [account] = await tx.$queryRaw<
      { id: string; platform: string; platformAccountId: string; tokenMetadata: Prisma.JsonValue }[]
    >`
      SELECT id, platform, "platformAccountId", "tokenMetadata" FROM "connected_account"
      WHERE id = ${variant.accountId} AND "workspaceId" = ${workspaceId} AND "userId" = ${ownerId}
      FOR SHARE
    `;
    const profileId = variant.destination.platformAccountId;
    const matchesProfile =
      account?.platformAccountId === profileId ||
      (account?.platform === "instagram" &&
        getVerifiedInstagramProfileIds(decryptTokenMetadata(account.tokenMetadata)).includes(profileId));
    if (!account || normalizePlatformId(account.platform) !== variant.platform || !matchesProfile)
      throw new ConflictError(
        serverMessage("A selected account is unavailable. Choose an account connected to this workspace."),
      );
    destinations.push({ variant, accountId: account.id });
  }
  return destinations;
}
