import { reconnectHref } from "@/lib/accounts/reconnect-navigation";
import { ForbiddenError, NotFoundError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";
import { workspaceIdSchema } from "@/lib/workspaces/contracts";

import { getAppBaseUrl, hasMcpScope, type McpScope } from "./config";

type WorkspaceToolContext = { userId: string; scope?: string | null; teamWorkspacesEnabled?: boolean };

export const mcpWorkspaceId = workspaceIdSchema
  .optional()
  .describe("Team workspace ID from list_workspaces. Omit to use the Personal Workspace. Never guess an ID.");

export function requireWorkspaceScope(context: WorkspaceToolContext, scope: McpScope) {
  if (!hasMcpScope(context.scope, scope)) {
    throw new ForbiddenError(`This SimplePost connection requires the ${scope} OAuth permission.`);
  }
  if (!context.teamWorkspacesEnabled) throw new NotFoundError("Workspace not found");
}

export async function resolveMcpWorkspace(context: WorkspaceToolContext, id?: string, write = false) {
  if (!id) return { userId: context.userId, workspaceId: null, canManage: true };
  requireWorkspaceScope(context, write ? "workspaces:write" : "workspaces:read");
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
