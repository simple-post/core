import { z } from "zod";

import { YOUTUBE_WEB_ONLY_GUIDE_URL, YOUTUBE_WEB_ONLY_NOTICE } from "@/lib/youtube/api-access";

import { getAppBaseUrl } from "./config";

const appOnlyMessage = `${YOUTUBE_WEB_ONLY_NOTICE} YouTube view counts and other analytics are available only in the signed-in SimplePost app. Chat agents can’t access YouTube analytics.`;

export function youtubeAnalyticsLink(workspaceId?: string | null): string {
  const params = new URLSearchParams({ platform: "youtube" });
  if (workspaceId) params.set("workspace", workspaceId);
  return `${getAppBaseUrl()}/analytics?${params}`;
}

const unavailableMessage = `${YOUTUBE_WEB_ONLY_NOTICE} YouTube analytics are not available in SimplePost for this account yet. The numbers are in YouTube Studio.`;

export const youtubeAnalyticsNoticeSchema = z.object({
  availability: z
    .enum(["app_only", "not_available"])
    .describe("app_only: the user can see them in the signed-in web app. not_available: SimplePost has none yet."),
  message: z.string().describe("Explain this app-only restriction when the user asks for YouTube analytics."),
  url: z
    .string()
    .optional()
    .describe("Give the user this signed-in SimplePost dashboard link. Absent when there is nothing to see there."),
});

/** `available` is whether this account can open YouTube analytics in the web app. */
export function youtubeAnalyticsNotice(
  workspaceId?: string | null,
  available = true,
): z.infer<typeof youtubeAnalyticsNoticeSchema> {
  return available
    ? { availability: "app_only", message: appOnlyMessage, url: youtubeAnalyticsLink(workspaceId) }
    : { availability: "not_available", message: unavailableMessage };
}

export function youtubeAnalyticsMessage(workspaceId?: string | null, available = true): string {
  const { message, url } = youtubeAnalyticsNotice(workspaceId, available);
  return url ? `${message} [Open YouTube analytics in SimplePost](${url}).` : message;
}

export const youtubeAnalyticsToolGuidance =
  "YouTube metrics are available only in the signed-in SimplePost app. For YouTube analytics, give the dashboard link instead of using publishing history or filling in missing metrics.";

const availableAnalyticsInstructions = () => `# YouTube analytics

For requests about YouTube views, watch time, subscribers, or other video or channel metrics, reply directly: ${youtubeAnalyticsMessage()} If the exact team workspace ID is already known, include it as the workspace query parameter.

Skip analytics and publishing-history lookups for YouTube-only metrics requests. If a tool returns a youtubeAnalytics notice, use its message and URL. Do not retry, show a table of unavailable metrics, or describe the app-only restriction as a connection, permissions, or integration problem. For mixed-platform requests, report only the available platforms and give the YouTube dashboard link separately.`;

const unavailableAnalyticsInstructions = `# YouTube analytics

For requests about YouTube views, watch time, subscribers, or other video or channel metrics, reply directly: ${unavailableMessage} Do not link the SimplePost analytics page for YouTube, even where a tool description mentions a dashboard link, and do not suggest reconnecting the channel.

Skip analytics and publishing-history lookups for YouTube-only metrics requests. For mixed-platform requests, report the available platforms and say YouTube numbers are in YouTube Studio.`;

export function youtubeAnalyticsInstructions(analyticsAvailable = true): string {
  return `# YouTube is web-only
${YOUTUBE_WEB_ONLY_NOTICE} MCP cannot connect a channel, access YouTube data or prepare, schedule or publish for YouTube, even with later approval.

Tell the user why: Google's YouTube API Services Developer Policies (section III.I) do not allow SimplePost to offer an API service that gives other apps access to YouTube data or functionality. This is Google's rule, not a connection, permission or plan problem, and reconnecting the channel will not change it.

For YouTube alone, explain this without calling a tool. For mixed requests, proceed for the other requested destinations only and say YouTube was skipped. For drafts and scheduled posts, tell the user to add YouTube in the web app before the post goes live. If the other destinations already published, tell them to create a separate YouTube post in the web app. Link ${YOUTUBE_WEB_ONLY_GUIDE_URL}. Never suggest the API, CLI or another integration as a workaround.

Planned posts are the one exception: \`get_schedule\` and \`show_schedule\` also list posts that include YouTube, with their text, time and status in SimplePost. Such an entry has a \`webUrl\`. Give the user that link to open or change the post; other tools reject its ID.

${analyticsAvailable ? availableAnalyticsInstructions() : unavailableAnalyticsInstructions}`;
}
