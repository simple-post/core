import { getAppBaseUrl } from "./config";

export function youtubeAnalyticsLink(workspaceId?: string | null): string {
  const params = new URLSearchParams({ platform: "youtube" });
  if (workspaceId) params.set("workspace", workspaceId);
  return `${getAppBaseUrl()}/analytics?${params}`;
}

export function youtubeAnalyticsMessage(workspaceId?: string | null): string {
  return `YouTube analytics are not available over MCP. Open [YouTube analytics in SimplePost](${youtubeAnalyticsLink(workspaceId)}).`;
}
