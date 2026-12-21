/**
 * Which platforms a feature works for, and which are still coming soon.
 * The list covers the networks the product pages talk about; "supported" means
 * the integration exists and the account has been granted the platform.
 */
export const SUPPORT_PLATFORMS = ["x", "bluesky", "instagram", "threads", "facebook", "youtube", "tiktok"] as const;

export type SupportFeature = "analytics" | "inbox";

export interface PlatformSupport {
  supported: string[];
  comingSoon: string[];
}

/** `granted` is the account's explicit platform list; undefined means every platform is granted. */
export function splitPlatformSupport(
  granted: readonly string[] | undefined,
  isImplemented: (platform: string) => boolean,
  feature?: SupportFeature,
): PlatformSupport {
  const platforms: readonly string[] =
    feature === "analytics" ? [...SUPPORT_PLATFORMS, "pinterest"] : SUPPORT_PLATFORMS;
  const supported = platforms.filter(
    (platform) => isImplemented(platform) && (granted === undefined || granted.includes(platform)),
  );
  return { supported, comingSoon: platforms.filter((platform) => !supported.includes(platform)) };
}
