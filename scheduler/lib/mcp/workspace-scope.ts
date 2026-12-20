import { reconnectHref } from "@/lib/accounts/reconnect-navigation";
import { hasFeature } from "@/lib/features";
import { NotFoundError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";
import { workspaceIdSchema } from "@/lib/workspaces/contracts";

import { getAppBaseUrl, hasMcpScope } from "./config";

type WorkspaceToolContext = { userId: string; teamWorkspacesEnabled?: boolean };

// Keep validating a supplied workspace ID outside the team pilot too. Stripping
// it as an unknown field could silently run the same request in Personal.
export const mcpWorkspaceId = workspaceIdSchema.optional().describe("Team workspace ID returned by list_workspaces.");

export async function hasTeamWorkspaceMcpAccess(userId: string, scope: string | null | undefined) {
  return (
    (hasMcpScope(scope, "posts:read") || hasMcpScope(scope, "posts:write")) && hasFeature(userId, "TEAM_WORKSPACES")
  );
}

/** Tool handlers enforce the OAuth scope for the operation before resolving its destination. */
export async function resolveMcpWorkspace(context: WorkspaceToolContext, id?: string, write = false) {
  if (!id) return { userId: context.userId, workspaceId: null, canConnect: true, canManage: true, canEdit: true };
  if (!context.teamWorkspacesEnabled) throw new NotFoundError("Workspace not found");
  return workspaceConnections(context.userId, id, write);
}

export function mcpReconnectUrl(
  accountId: string,
  page: "/accounts" | "/analytics" | "/inbox",
  workspaceId: string | null,
) {
  const returnTo = workspaceId ? `${page}?workspace=${encodeURIComponent(workspaceId)}` : page;
  return `${getAppBaseUrl()}${reconnectHref(accountId, returnTo, workspaceId ?? undefined)}`;
}
