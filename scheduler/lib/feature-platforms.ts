import { Feature, type Prisma } from "@prisma/client";
import { PlatformSchema } from "@simple-post/sdk";
import { mapPlatformName } from "@simple-post/sdk/platform-names";

import { pricingEnabled } from "@/lib/billing/plans";
import { hasFeature } from "@/lib/features";
import { prisma } from "@/lib/prisma";

type PlatformFeature = "POST_ANALYTICS" | "SOCIAL_INBOX" | "ENGAGEMENT_ADVANCED";

export function storedPlatformNames(platforms: readonly string[]): string[] {
  return [
    ...new Set(
      platforms.flatMap((name) => {
        const platform = mapPlatformName(name);
        return platform === "x" ? ["x", "twitter"] : [platform];
      }),
    ),
  ];
}

function releasePlatforms(feature: PlatformFeature) {
  // Never part of a plan, so only an individual grant opens it.
  if (feature === "ENGAGEMENT_ADVANCED") return [];
  return storedPlatformNames(
    feature === "POST_ANALYTICS" ? ["x", "bluesky", "pinterest", "tiktok", "youtube"] : ["x", "bluesky"],
  );
}
/** No list means inherited access. An empty list grants no platforms. */
export async function featurePlatforms(
  userId: string,
  feature: PlatformFeature,
  client: Pick<Prisma.TransactionClient, "userFeature"> = prisma,
): Promise<string[] | undefined> {
  const grant = await client.userFeature.findUnique({
    where: { userId_feature: { userId, feature } },
    select: { restrictPlatforms: true, platforms: true },
  });
  if (pricingEnabled() && !grant) return releasePlatforms(feature);
  return grant?.restrictPlatforms ? storedPlatformNames(grant.platforms) : undefined;
}

export async function hasPlatformFeature(userId: string, feature: PlatformFeature, platform: string): Promise<boolean> {
  if (!(await hasFeature(userId, Feature[feature]))) return false;
  const platforms = await featurePlatforms(userId, feature);
  return platforms === undefined || platforms.includes(mapPlatformName(platform));
}

export function intersectPlatforms(first?: string[], second?: string[]): string[] | undefined {
  if (first === undefined) return second === undefined ? undefined : storedPlatformNames(second);
  const scope = storedPlatformNames(first);
  if (second === undefined) return scope;
  const requested = new Set(storedPlatformNames(second));
  return scope.filter((platform) => requested.has(platform));
}

/** Applies the caller's grant and any explicit limit on the workspace connection owner. */
export async function scopedFeaturePlatforms(
  feature: PlatformFeature,
  actorId: string,
  ownerId = actorId,
  selected?: string[],
  client: Pick<Prisma.TransactionClient, "userFeature"> = prisma,
): Promise<string[] | undefined> {
  const actor = await featurePlatforms(actorId, feature, client);
  const owner = ownerId === actorId ? undefined : await featurePlatforms(ownerId, feature, client);
  return intersectPlatforms(intersectPlatforms(actor, owner), selected);
}

/** Match a row's platform against its owner's explicit allowance in background jobs. */
export function platformGrantWhere(feature: PlatformFeature) {
  return [
    ...(pricingEnabled()
      ? [
          { platform: { in: releasePlatforms(feature) }, user: { features: { none: { feature } } } },
          { user: { features: { some: { feature, restrictPlatforms: false } } } },
        ]
      : [{ user: { features: { none: { feature, restrictPlatforms: true } } } }]),
    ...PlatformSchema.options.map((platform) => ({
      platform: { in: storedPlatformNames([platform]) },
      user: { features: { some: { feature, restrictPlatforms: true, platforms: { has: platform } } } },
    })),
  ] satisfies Array<{ platform?: Prisma.StringFilter; user: Prisma.UserWhereInput }>;
}
