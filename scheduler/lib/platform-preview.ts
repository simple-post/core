import { normalizePreviewPlatform as nativePreview } from "@simple-post/preview";

import { ALL_SOCIAL_PLATFORMS, getPlatformById } from "@/components/visual/platforms";

import type { Platform } from "@simple-post/sdk";

// The switcher renders a plain content preview for registered destinations
// without a dedicated renderer in @simple-post/preview.
export type PreviewPlatform = Platform;
export const PREVIEW_PLATFORMS = ALL_SOCIAL_PLATFORMS.map((platform) => platform.id as PreviewPlatform);

export function normalizePreviewPlatform(value: string): PreviewPlatform | undefined {
  return nativePreview(value) ?? (getPlatformById(value.toLowerCase())?.id as PreviewPlatform | undefined);
}

export function getUniquePreviewPlatforms(values: readonly string[]): PreviewPlatform[] {
  return [...new Set(values.map((value) => normalizePreviewPlatform(value)).filter((id) => id !== undefined))];
}

export const PREVIEW_FRAME_WIDTH = 390;
