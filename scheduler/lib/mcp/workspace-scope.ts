import { reconnectHref } from "@/lib/accounts/reconnect-navigation";
import { hasFeature } from "@/lib/features";
import { serverMessage } from "@/lib/i18n/server";
import { ForbiddenError, NotFoundError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";
import { workspaceIdSchema } from "@/lib/workspaces/contracts";

import { getAppBaseUrl, hasMcpScope } from "./config";

type WorkspaceToolContext = { userId: string; scope?: string | null; teamWorkspacesEnabled?: boolean };

// Keep validating a supplied workspace ID outside the team pilot too. Stripping
// it as an unknown field could silently run the same request in Personal.
export const mcpWorkspaceId = workspaceIdSchema.optional().describe("Team workspace ID returned by list_workspaces.");

export async function hasTeamWorkspaceMcpAccess(userId: string, scope: string | null | undefined) {
  return hasMcpScope(scope, "posts:read") && hasFeature(userId, "TEAM_WORKSPACES");
}

export async function resolveMcpWorkspace(context: WorkspaceToolContext, id?: string, write = false) {
  if (!id) return { userId: context.userId, workspaceId: null, canManage: true };
  if (!context.teamWorkspacesEnabled) throw new NotFoundError("Workspace not found");
  if (!hasMcpScope(context.scope, "posts:read") || (write && !hasMcpScope(context.scope, "posts:write"))) {
    throw new ForbiddenError(serverMessage("The connected app does not have permission for this request"));
  }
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
