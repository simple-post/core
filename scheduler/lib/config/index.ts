import { ALL_SOCIAL_PLATFORMS, normalizePlatformId } from "@/components/visual/platforms";
import { appSettings } from "@/lib/config/runtime";
export * from "@/components/visual/platforms";

export const SOCIAL_PLATFORM_IDS = ALL_SOCIAL_PLATFORMS.map((platform) => platform.id);

export function parseEnabledSocialProviderIds(value: string | undefined): Set<string> {
  const configured = (value ?? "")
    .split(",")
    .map((id) => id.trim().toLowerCase())
    .filter(Boolean);

  if (configured.includes("*")) return new Set(SOCIAL_PLATFORM_IDS);

  const supported = new Set(SOCIAL_PLATFORM_IDS);
  return new Set(configured.filter((id) => supported.has(id)));
}

const enabledSocialProviderIds = parseEnabledSocialProviderIds(appSettings.NEXT_PUBLIC_ENABLED_SOCIAL_PROVIDERS);

/** Providers available for new connections in this deployment. Disabled by default. */
export const SOCIAL_PLATFORMS = ALL_SOCIAL_PLATFORMS.filter((platform) => enabledSocialProviderIds.has(platform.id));

/** YouTube publishing is restricted to the signed-in web app. */
export const MCP_SOCIAL_PLATFORMS = SOCIAL_PLATFORMS.filter((platform) => platform.id !== "youtube");

export function isSocialPlatformEnabled(platformId: string): boolean {
  return enabledSocialProviderIds.has(normalizePlatformId(platformId));
}
