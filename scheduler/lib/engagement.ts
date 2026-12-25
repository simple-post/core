import { Feature, type Prisma } from "@prisma/client";
import { PlatformSchema } from "@simple-post/sdk";
import { mapPlatformName } from "@simple-post/sdk/platform-names";

import {
  featurePlatforms,
  intersectPlatforms,
  platformGrantWhere,
  scopedFeaturePlatforms,
  storedPlatformNames,
} from "@/lib/feature-platforms";
import { hasFeature, usersWithFeature } from "@/lib/features";
import { NotFoundError } from "@/lib/utils/errors";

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

/** Platforms where both the grant and the Inbox are open, which decides the reply and mention permissions to ask for. */
export async function engagedInboxPlatforms(ownerId: string, actorId = ownerId): Promise<string[]> {
  const open = await engagementPlatforms(ownerId, actorId);
  if (open.length === 0) return [];
  return intersectPlatforms(open, await scopedFeaturePlatforms(Feature.SOCIAL_INBOX, actorId, ownerId)) ?? [];
}

/** Answers like a route that does not exist, so nobody without the grant learns that it does. */
export async function requireEngagement(ownerId: string, actorId = ownerId): Promise<string[]> {
  const open = await engagementPlatforms(ownerId, actorId);
  if (open.length === 0) throw new NotFoundError();
  return open;
}

/** The same grant for background jobs, matched against the owner of each connected account. */
export function engagementAccountWhere() {
  return {
    user: usersWithFeature(Feature.ENGAGEMENT_ADVANCED),
    OR: platformGrantWhere(Feature.ENGAGEMENT_ADVANCED),
  } satisfies Prisma.ConnectedAccountWhereInput;
}
