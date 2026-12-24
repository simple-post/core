import { z } from "zod";

import { getAppBaseUrl } from "./config";

const appOnlyMessage =
  "Google limits SimplePost’s YouTube access to the signed-in web app. YouTube view counts and other analytics are available only in the signed-in SimplePost app. Chat agents can’t access YouTube analytics.";

export function youtubeAnalyticsLink(workspaceId?: string | null): string {
  const params = new URLSearchParams({ platform: "youtube" });
  if (workspaceId) params.set("workspace", workspaceId);
  return `${getAppBaseUrl()}/analytics?${params}`;
}

export const youtubeAnalyticsNoticeSchema = z.object({
  availability: z.literal("app_only"),
  message: z.string().describe("Explain this app-only restriction when the user asks for YouTube analytics."),
  url: z.string().describe("Give the user this signed-in SimplePost dashboard link."),
});

export function youtubeAnalyticsNotice(workspaceId?: string | null): z.infer<typeof youtubeAnalyticsNoticeSchema> {
  return { availability: "app_only", message: appOnlyMessage, url: youtubeAnalyticsLink(workspaceId) };
}

export function youtubeAnalyticsMessage(workspaceId?: string | null): string {
  const { message, url } = youtubeAnalyticsNotice(workspaceId);
  return `${message} [Open YouTube analytics in SimplePost](${url}).`;
}

export const youtubeAnalyticsToolGuidance =
  "YouTube metrics are available only in the signed-in SimplePost app. For YouTube analytics, give the dashboard link instead of using publishing history or filling in missing metrics.";

export function youtubeAnalyticsInstructions(): string {
  return `# YouTube is web-only
Google only allows SimplePost to offer YouTube in the signed-in web app. MCP cannot connect a channel, access YouTube data or prepare, schedule or publish for YouTube, even with later approval. For YouTube alone, explain this without calling a tool. For mixed requests, proceed for the other requested destinations only. Say YouTube was skipped. For drafts and scheduled videos, tell the user to add YouTube manually in the web app before publication: https://docs.simplepost.social/youtube-web-app. Never suggest the API or CLI as a workaround.

# YouTube analytics

For requests about YouTube views, watch time, subscribers, or other video or channel metrics, reply directly: ${youtubeAnalyticsMessage()} If the exact team workspace ID is already known, include it as the workspace query parameter.

Skip analytics and publishing-history lookups for YouTube-only metrics requests. If a tool returns a youtubeAnalytics notice, use its message and URL. Do not retry, show a table of unavailable metrics, or describe the app-only restriction as a connection, permissions, or integration problem. For mixed-platform requests, report only the available platforms and give the YouTube dashboard link separately.`;
}
