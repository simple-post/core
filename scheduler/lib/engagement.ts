import { Feature } from "@prisma/client";
import { PlatformSchema } from "@simple-post/sdk";
import { mapPlatformName } from "@simple-post/sdk/platform-names";

import { featurePlatforms, intersectPlatforms, storedPlatformNames } from "@/lib/feature-platforms";
import { hasFeature } from "@/lib/features";

/**
 * Platforms on which ENGAGEMENT_ADVANCED is open, as stored on connected accounts. Both the connection owner and
 * the person acting need the grant. A grant may be limited to some platforms; no list means all of them.
 */
export async function engagementPlatforms(ownerId: string, actorId = ownerId): Promise<string[]> {
  const people = [...new Set([ownerId, actorId])];
  const granted = await Promise.all(people.map((id) => hasFeature(id, Feature.ENGAGEMENT_ADVANCED)));
  if (granted.includes(false)) return [];
  const scopes = await Promise.all(people.map((id) => featurePlatforms(id, Feature.ENGAGEMENT_ADVANCED)));
  return intersectPlatforms(scopes[0], scopes[1]) ?? storedPlatformNames(PlatformSchema.options);
}

export async function hasEngagement(platform: string, ownerId: string, actorId = ownerId): Promise<boolean> {
  const open = await engagementPlatforms(ownerId, actorId);
  return open.includes(mapPlatformName(platform));
}
