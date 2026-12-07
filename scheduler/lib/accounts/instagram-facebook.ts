export const INSTAGRAM_FACEBOOK_SCOPES = [
  "instagram_basic",
  "instagram_content_publish",
  "pages_show_list",
  "pages_read_engagement",
  "business_management",
];

export const INSTAGRAM_FACEBOOK_ENABLED = process.env.NEXT_PUBLIC_INSTAGRAM_FACEBOOK_LOGIN === "true";

export function usesInstagramFacebookLogin(metadata: unknown): boolean {
  return (
    !!metadata && typeof metadata === "object" && "instagramLogin" in metadata && metadata.instagramLogin === "facebook"
  );
}
