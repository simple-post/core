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
  availability: z.literal("app_only"),
  message: z.string().describe("Explain this app-only restriction when the user asks for YouTube analytics."),
  url: z.string().describe("Give the user this signed-in SimplePost dashboard link."),
});

export function youtubeAnalyticsNotice(workspaceId?: string | null): z.infer<typeof youtubeAnalyticsNoticeSchema> {
  return { availability: "app_only", message: appOnlyMessage, url: youtubeAnalyticsLink(workspaceId) };
}

/** `available` is whether this account can open YouTube analytics in the web app. */
export function youtubeAnalyticsMessage(workspaceId?: string | null, available = true): string {
  if (!available) return unavailableMessage;
  const { message, url } = youtubeAnalyticsNotice(workspaceId);
  return `${message} [Open YouTube analytics in SimplePost](${url}).`;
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

To create or change a post for YouTube alone, explain this without calling a tool. For mixed requests, proceed for the other requested destinations only and say YouTube was skipped. For drafts and scheduled posts, tell the user to add YouTube in the web app before the post goes live. If the other destinations already published, tell them to create a separate YouTube post in the web app. Link ${YOUTUBE_WEB_ONLY_GUIDE_URL}. Never suggest the API, CLI or another integration as a workaround.

Posts saved in SimplePost are never hidden. \`inspect_posts\`, \`get_schedule\`, \`show_schedule\` and \`show_post_preview\` show drafts, scheduled, published and failed posts that include YouTube, with their text, media, time and status, because that is SimplePost's own data. YouTube links, errors and metrics are left out. Tools that change a post reject one that includes YouTube. To add, change or check YouTube, give the user this link with its postId: ${getAppBaseUrl()}/posts/{postId} (for a team post, add ?workspace={workspaceId}).

${analyticsAvailable ? availableAnalyticsInstructions() : unavailableAnalyticsInstructions}`;
}
