import { PlatformSchema } from "@simple-post/sdk";

import { intersectPlatforms, scopedFeaturePlatforms } from "@/lib/feature-platforms";

const externalAnalyticsPlatforms = PlatformSchema.options.filter((platform) => platform !== "youtube");

export async function analyticsPlatforms(
  actorId: string,
  ownerId = actorId,
  web = false,
): Promise<string[] | undefined> {
  const grant = await scopedFeaturePlatforms("POST_ANALYTICS", actorId, ownerId);
  return web ? grant : intersectPlatforms(grant, externalAnalyticsPlatforms);
}
