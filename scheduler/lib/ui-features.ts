import { type Feature } from "@prisma/client";

import { appSettings } from "@/lib/config/runtime";
import { getUserFeatures } from "@/lib/features";
import { mediaPilot } from "@/lib/media-library/pilot";

/**
 * The features whose controls this person may see. The web app reads them from
 * /api/v1/features and the MCP App from its workspace payload, so a gate added
 * here applies to both.
 */
export async function getUiFeatures(user: { id: string; email: string; emailVerified?: boolean }): Promise<Feature[]> {
  const media =
    (appSettings.POST_MEDIA_SECRET?.length ?? 0) >= 32 &&
    mediaPilot({ email: user.email, emailVerified: user.emailVerified === true });
  const features = await getUserFeatures(user.id);
  return features.filter((feature) => feature !== "MEDIA" || media);
}
