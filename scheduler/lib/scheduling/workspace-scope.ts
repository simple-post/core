import { serverMessage } from "@/lib/i18n/server";
import { prisma } from "@/lib/prisma";
import { BadRequestError, NotFoundError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";

/**
 * A scheduling workspace is either Personal (`workspaceId: null`, rows owned
 * by the user) or a team workspace (rows addressed by `workspaceId` alone).
 * `ownerId` is the user stored on new rows: the actor for Personal and the
 * workspace creator for team workspaces, matching connected account ownership.
 */
export interface SchedulingWorkspace {
  workspaceId: string | null;
  ownerId: string;
}

/**
 * Read access: any workspace member (Personal: the user). Write access: a
 * workspace Admin (Personal: the user). Throws NotFound/Forbidden otherwise.
 */
export async function resolveSchedulingWorkspace(
  actorId: string,
  workspaceId: string | null | undefined,
  access: "read" | "write",
): Promise<SchedulingWorkspace> {
  if (!workspaceId) return { workspaceId: null, ownerId: actorId };
  const connection = await workspaceConnections(actorId, workspaceId, access === "write" ? "connect" : false);
  return { workspaceId, ownerId: connection.userId };
}

/** Prisma `where` fragment selecting every row of a scheduling workspace. */
export function schedulingWorkspaceWhere({ workspaceId, ownerId }: SchedulingWorkspace) {
  return workspaceId ? { workspaceId } : { userId: ownerId, workspaceId: null };
}

/**
 * The workspace (null = Personal) that all of `accountIds` belong to. Posts
 * and their categories live in exactly one workspace, so mixed destinations
 * are rejected.
 */
export async function resolveAccountsWorkspace(userId: string, accountIds: string[]): Promise<string | null> {
  const accounts = await prisma.connectedAccount.findMany({
    where: { id: { in: accountIds }, userId },
    select: { id: true, workspaceId: true },
  });
  if (accounts.length !== new Set(accountIds).size) {
    throw new NotFoundError(serverMessage("One or more accounts were not found"));
  }
  const workspaces = new Set(accounts.map((account) => account.workspaceId ?? null));
  if (workspaces.size > 1) {
    throw new BadRequestError(serverMessage("Accounts from different workspaces cannot share one post."));
  }
  return [...workspaces][0] ?? null;
}
