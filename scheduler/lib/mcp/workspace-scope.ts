import { reconnectHref } from "@/lib/accounts/reconnect-navigation";
import { hasFeature } from "@/lib/features";
import { serverMessage } from "@/lib/i18n/server";
import { ForbiddenError, NotFoundError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";
import { workspaceIdSchema } from "@/lib/workspaces/contracts";

import { getAppBaseUrl, hasMcpScope, type McpScope } from "./config";

type WorkspaceToolContext = { userId: string; scope?: string | null; teamWorkspacesEnabled?: boolean };

// Keep validating a supplied workspace ID for Personal grants too. Stripping
// it as an unknown field could silently run the same request in Personal.
export const mcpWorkspaceId = workspaceIdSchema
  .optional()
  .describe(
    "Team workspace ID from list_workspaces. Requires workspace OAuth access. Omit to use the Personal Workspace. Never guess an ID.",
  );

export async function hasTeamWorkspaceMcpAccess(userId: string, scope: string | null | undefined) {
  return hasMcpScope(scope, "workspaces:read") && hasFeature(userId, "TEAM_WORKSPACES");
}

export class WorkspaceScopeError extends ForbiddenError {
  constructor(readonly scope: McpScope) {
    super(serverMessage("This SimplePost connection requires the {{scope}} OAuth permission.", { scope }));
  }
}

export function requireWorkspaceScope(context: WorkspaceToolContext, scope: McpScope) {
  if (!hasMcpScope(context.scope, scope)) {
    throw new WorkspaceScopeError(scope);
  }
  if (!context.teamWorkspacesEnabled) throw new NotFoundError("Workspace not found");
}

export async function resolveMcpWorkspace(context: WorkspaceToolContext, id?: string, write = false) {
  if (!id) return { userId: context.userId, workspaceId: null, canManage: true };
  if (write && !hasMcpScope(context.scope, "workspaces:read")) throw new WorkspaceScopeError("workspaces:write");
  requireWorkspaceScope(context, "workspaces:read");
  if (write) requireWorkspaceScope(context, "workspaces:write");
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
