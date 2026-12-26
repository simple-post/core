import { getAppBaseUrl } from "@/lib/mcp/config";
import { prisma } from "@/lib/prisma";
import {
  assertSupportedPost,
  YOUTUBE_WEB_ONLY_GUIDE_URL,
  YOUTUBE_WEB_ONLY_NOTICE,
  youtubeUnsupported,
} from "@/lib/youtube/api-access";

export { YOUTUBE_WEB_ONLY_MESSAGE as youtubeMcpNotice } from "@/lib/youtube/api-access";

// A post published with postingMode "now" can no longer be edited, so cover both outcomes.
export const youtubeMcpHint = `YouTube was skipped. ${YOUTUBE_WEB_ONLY_NOTICE} To include it, open the draft or scheduled post in the web app and add YouTube before it goes live. If the other destinations have already published, create a separate post with only YouTube there. ${YOUTUBE_WEB_ONLY_GUIDE_URL}`;

/** Where the user adds YouTube to a saved post, or changes a post that has it. */
export function youtubeWebAppLink(postId: string, workspaceId?: string): string {
  const query = workspaceId ? `?workspace=${encodeURIComponent(workspaceId)}` : "";
  return `Open this post in the web app to add, change or check YouTube: ${getAppBaseUrl()}/posts/${encodeURIComponent(postId)}${query}`;
}

/** The YouTube destinations of saved posts, without anything read from the channel. */
export async function youtubeDestinations(userId: string) {
  const channels = await prisma.connectedAccount.findMany({
    where: { userId, workspaceId: null, platform: "youtube" },
    select: { id: true },
  });
  return channels.map(({ id }) => ({
    accountId: id,
    platform: "youtube",
    username: null,
    displayName: "YouTube",
    profilePicture: null,
    credentialStatus: {
      state: "web_only",
      severity: "ok" as const,
      label: "Web app only",
      message: "YouTube is managed in the SimplePost web app.",
      action: "none" as const,
      expiresAt: null,
      refreshTokenExpiresAt: null,
    },
  }));
}

type Targets = {
  accountIds?: string[];
  accountOptions?: Record<string, unknown>;
  accountOverrides?: Record<string, unknown>;
  accountSchedules?: { accountId: string }[];
  quotePostId?: string | null;
};

export async function withoutYouTube(userId: string, input: Targets, workspaceId?: string) {
  const ids = new Set([
    ...(input.accountIds ?? []),
    ...Object.keys(input.accountOptions ?? {}),
    ...Object.keys(input.accountOverrides ?? {}),
    ...(input.accountSchedules ?? []).map((row) => row.accountId),
  ]);
  if (input.quotePostId) await assertSupportedPost(userId, input.quotePostId);
  if (ids.size === 0) return false;
  const rows = await prisma.connectedAccount.findMany({
    where: {
      ...(workspaceId ? { workspaceId, workspace: { members: { some: { userId } } } } : { userId, workspaceId: null }),
      platform: "youtube",
      id: { in: [...ids] },
    },
    select: { id: true, platform: true },
  });
  const blocked = new Set(rows.map((row) => row.id));
  for (const id of ids) if (id.toLowerCase() === "youtube") blocked.add(id);
  if (blocked.size === 0) return false;
  const allowed = input.accountIds?.filter((id) => !blocked.has(id));
  // Never turn a YouTube-only selection into an empty/default target list.
  if (!allowed?.length) youtubeUnsupported();
  input.accountIds = allowed;
  for (const id of blocked) {
    delete input.accountOptions?.[id];
    delete input.accountOverrides?.[id];
  }
  if (input.accountSchedules)
    input.accountSchedules = input.accountSchedules.filter((row) => !blocked.has(row.accountId));
  return true;
}

// The SDK supplies a fresh, validated input. Strip only destination fields,
// never free text, media or an unrelated tool's opaque JSON.
export async function filterMcpTargets(
  userId: string,
  name: string,
  input: Targets & {
    workspaceId?: string;
    content?: Targets;
    patch?: Targets;
    imageSource?: Targets;
  },
) {
  if (
    [
      "create_post",
      "preview_post",
      "show_post_preview",
      "validate_post",
      "update_scheduled_post",
      "get_next_posting_slots",
    ].includes(name)
  )
    return withoutYouTube(userId, input, input.workspaceId);
  const editor = input.content ?? input.patch ?? input.imageSource;
  return editor && typeof editor === "object" ? withoutYouTube(userId, editor) : false;
}
