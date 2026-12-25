import { appSettings } from "@/lib/config/runtime";
const permissions: Readonly<Record<string, readonly string[]>> = {
  x: ["like.read", "like.write"],
  facebook: ["pages_read_engagement", "pages_read_user_content", "pages_manage_engagement"],
  instagram: ["instagram_business_manage_comments"],
  threads: ["threads_read_replies"],
  linkedin: ["r_member_social_feed", "w_member_social_feed"],
  youtube: ["https://www.googleapis.com/auth/youtube.force-ssl"],
};

const mentionScopes: Record<string, readonly string[]> = {
  threads: ["threads_manage_mentions"],
  linkedin: ["rw_organization_admin", "w_organization_social_feed"],
  facebook: ["pages_read_user_content"],
  instagram: ["instagram_basic", "instagram_manage_comments", "pages_manage_metadata"],
};

export function telegramMentionsEnabled(): boolean {
  return Boolean(
    appSettings.TELEGRAM_MENTION_WEBHOOK_SECRET &&
    appSettings.SOCIAL_MENTION_PLATFORMS?.toLowerCase()
      .split(/[\s,]+/u)
      .includes("telegram"),
  );
}

export function enabledMentionStreams(platform: string, nativeId: string): string[] {
  const configured = new Set((appSettings.SOCIAL_MENTION_PLATFORMS ?? "bluesky").toLowerCase().split(/[\s,]+/u));
  const key = platform.toLowerCase() === "twitter" ? "x" : platform.toLowerCase();
  if (key === "linkedin" && !/^urn:li:organization:\d+$/u.test(nativeId)) return [];
  const streams =
    key === "facebook" ? ["facebook", "instagram"] : ["x", "linkedin", "threads", "bluesky"].includes(key) ? [key] : [];
  return streams.filter((stream) => configured.has(stream));
}

export function canViewLinkedInMentions(
  session: { user: { id: string }; session: { token: string } },
  ownerId: string,
  request: Request,
): boolean {
  const credential = session.session?.token;
  return Boolean(
    credential &&
    !request.headers.has("authorization") &&
    !["mcp", "cli", "api_key"].includes(credential) &&
    session.user.id === ownerId,
  );
}

/** Story replies need a private messaging permission, so the shared webhook alone does not enable them. */
export function storiesEnabled(): boolean {
  return appSettings.INSTAGRAM_STORY_REPLIES === "true" && Boolean(appSettings.INSTAGRAM_WEBHOOK_VERIFY_TOKEN);
}

/** `engaged` lists the platforms with ENGAGEMENT_ADVANCED. Without it nobody is asked for the permissions behind it. */
export function enabledCommentScopes(
  platform: string,
  nativeId = "",
  engaged: readonly string[] = [],
): readonly string[] {
  const configured = appSettings.SOCIAL_INBOX_OAUTH_PLATFORMS ?? "facebook,instagram,threads,x,youtube";
  const platforms = new Set(configured.toLowerCase().split(/[\s,]+/u));
  const page = platform === "linkedin" && nativeId.startsWith("urn:li:organization:");
  if (platform === "instagram" && platforms.has(platform) && storiesEnabled() && engaged.includes(platform))
    return [...permissions.instagram, "instagram_business_manage_messages"];
  return !page && platforms.has(platform) ? (permissions[platform] ?? []) : [];
}

export function mentionReadScopes(stream: string): readonly string[] {
  return (mentionScopes[stream] ?? []).filter((scope) => scope !== "w_organization_social_feed");
}

export function enabledInboxScopes(
  platform: string,
  nativeId = "",
  engaged: readonly string[] = [],
): readonly string[] {
  const scopes = enabledCommentScopes(platform, nativeId, engaged);
  // Instagram tagging is a Facebook Login feature, authorized with a Page token.
  return [
    ...new Set([
      ...scopes,
      ...enabledMentionStreams(platform, nativeId)
        .filter((s) => engaged.includes(s))
        .flatMap((stream) => mentionScopes[stream] ?? []),
    ]),
  ];
}

export function hasInboxScopes(scope: string | undefined | null, required: readonly string[]): boolean {
  const granted = new Set(scope?.split(/[\s,]+/u));
  return required.every(
    (permission) =>
      granted.has(permission) ||
      (permission === "instagram_business_manage_messages" && granted.has("instagram_manage_messages")) ||
      (permission === "instagram_business_manage_comments" && granted.has("instagram_manage_comments")),
  );
}
