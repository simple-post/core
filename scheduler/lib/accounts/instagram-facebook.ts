export const INSTAGRAM_FACEBOOK_SCOPES = [
  "instagram_basic",
  "instagram_content_publish",
  "pages_show_list",
  "pages_read_engagement",
  "business_management",
];

// This flag allows new Page connections and switches. Existing Page accounts remain usable.
export const INSTAGRAM_FACEBOOK_ENABLED = process.env.NEXT_PUBLIC_INSTAGRAM_FACEBOOK_LOGIN === "true";

export function usesInstagramFacebookLogin(metadata: unknown): boolean {
  return (
    !!metadata && typeof metadata === "object" && "instagramLogin" in metadata && metadata.instagramLogin === "facebook"
  );
}

export function getVerifiedInstagramProfileIds(metadata: unknown): string[] {
  if (
    !metadata ||
    typeof metadata !== "object" ||
    !("verifiedInstagramProfileIds" in metadata) ||
    !Array.isArray(metadata.verifiedInstagramProfileIds)
  )
    return [];
  return metadata.verifiedInstagramProfileIds.filter((id): id is string => typeof id === "string" && /^\d+$/u.test(id));
}
