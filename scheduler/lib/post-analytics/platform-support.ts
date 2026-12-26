import { supportsPostAnalytics } from "@simple-post/sdk/analytics";
import { mapPlatformName } from "@simple-post/sdk/platform-names";

import { PAUSED_ANALYTICS_PLATFORMS } from "@/lib/post-analytics/permissions";

export const analyticsImplemented = (platform: string) =>
  supportsPostAnalytics(platform) && !PAUSED_ANALYTICS_PLATFORMS.includes(platform);

/** Which of these networks have no analytics here. Their posts are missing from every total. */
export function withoutAnalytics(platforms: readonly string[], granted: readonly string[] | undefined): string[] {
  const allowed = granted?.map((platform) => mapPlatformName(platform));
  return [...new Set(platforms.map((platform) => mapPlatformName(platform)))]
    .filter((platform) => !analyticsImplemented(platform) || (allowed && !allowed.includes(platform)))
    .sort();
}
