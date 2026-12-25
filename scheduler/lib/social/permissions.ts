import { appSettings } from "@/lib/config/runtime";
const permissions: Readonly<Record<string, readonly string[]>> = {
  x: ["like.read", "like.write"],
  facebook: ["pages_read_engagement", "pages_read_user_content", "pages_manage_engagement"],
  instagram: ["instagram_business_manage_comments"],
  threads: ["threads_read_replies"],
  linkedin: ["r_member_social_feed", "w_member_social_feed"],
  youtube: ["https://www.googleapis.com/auth/youtube.force-ssl"],
};

/** Story replies need a private messaging permission, so the shared webhook alone does not enable them. */
export function storiesEnabled(): boolean {
  return appSettings.INSTAGRAM_STORY_REPLIES === "true" && Boolean(appSettings.INSTAGRAM_WEBHOOK_VERIFY_TOKEN);
}

/** `engaged` lists the platforms with ENGAGEMENT_ADVANCED. Without it nobody is asked for the permissions behind it. */
export function enabledInboxScopes(platform: string, engaged: readonly string[] = []): readonly string[] {
  const configured = appSettings.SOCIAL_INBOX_OAUTH_PLATFORMS ?? "facebook,instagram,threads,x,youtube";
  const platforms = new Set(configured.toLowerCase().split(/[\s,]+/u));
  if (platform === "instagram" && platforms.has(platform) && storiesEnabled() && engaged.includes(platform))
    return [...permissions.instagram, "instagram_business_manage_messages"];
  return platforms.has(platform) ? (permissions[platform] ?? []) : [];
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
