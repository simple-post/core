import { appSettings } from "@/lib/config/runtime";
const permissions: Readonly<Record<string, readonly string[]>> = {
  x: ["like.read", "like.write"],
  facebook: ["pages_read_engagement", "pages_read_user_content", "pages_manage_engagement"],
  instagram: ["instagram_business_manage_comments"],
  threads: ["threads_read_replies"],
  linkedin: ["r_member_social_feed", "w_member_social_feed"],
  youtube: ["https://www.googleapis.com/auth/youtube.force-ssl"],
};

export function enabledInboxScopes(platform: string): readonly string[] {
  const configured = appSettings.SOCIAL_INBOX_OAUTH_PLATFORMS ?? "facebook,instagram,threads,x,youtube";
  const platforms = new Set(configured.toLowerCase().split(/[\s,]+/u));
  if (platform === "instagram" && platforms.has(platform) && process.env.INSTAGRAM_STORY_VERIFY_TOKEN)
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
