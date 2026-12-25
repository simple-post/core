import { Feature } from "@prisma/client";

import { pricingEnabled } from "@/lib/billing/plans";
import { appSettings } from "@/lib/config/runtime";
import { serverMessage } from "@/lib/i18n/server";
import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/utils/errors";

/**
 * Features switched on for everyone, as a comma-separated list of `Feature`
 * enum names (e.g. `GLOBAL_FEATURES=IMAGE_FITTING`). This is the rollout lever
 * once a private feature is ready for all users: it needs no migration and no
 * per-user grants, and unsetting it reverts to grants alone. Unrecognized names
 * are ignored so a typo cannot switch something unintended on.
 */
function globallyEnabledFeatures(): Set<Feature> {
  const configured = appSettings.GLOBAL_FEATURES ?? "";
  const launch: Feature[] = pricingEnabled()
    ? [
        Feature.BIGBANG,
        Feature.VIDEO_EDITOR,
        Feature.MEDIA,
        Feature.TEAM_WORKSPACES,
        Feature.POST_ANALYTICS,
        Feature.SOCIAL_INBOX,
      ]
    : [];
  if (!configured) return new Set(launch);

  // Private pilots require a user_feature row even if listed in GLOBAL_FEATURES.
  const privatePilots = new Set<Feature>([
    Feature.MEDIA,
    Feature.FEED,
    Feature.SOCIAL_INBOX,
    Feature.TEAM_WORKSPACES,
    Feature.VIDEO_EDITOR,
    Feature.BIGBANG,
    Feature.INSTAGRAM_ADVANCED,
    Feature.ENGAGEMENT_ADVANCED,
  ]);
  const known = new Set<string>(Object.values(Feature).filter((feature) => !privatePilots.has(feature)));
  return new Set([
    ...launch,
    ...configured
      .split(",")
      .map((name) => name.trim().toUpperCase())
      .filter((name): name is Feature => known.has(name)),
  ]);
}

/** User relation predicate for background jobs that run without an authenticated session. */
export function usersWithFeature(feature: Feature) {
  return globallyEnabledFeatures().has(feature) ? {} : { features: { some: { feature } } };
}

export async function hasFeature(userId: string, feature: Feature): Promise<boolean> {
  if (globallyEnabledFeatures().has(feature)) return true;

  const grant = await prisma.userFeature.findUnique({
    where: { userId_feature: { userId, feature } },
    select: { userId: true },
  });
  return grant !== null;
}

export async function getUserFeatures(userId: string): Promise<Feature[]> {
  const grants = await prisma.userFeature.findMany({
    where: { userId },
    select: { feature: true },
  });
  // The UI reads this to decide which controls to show, so it has to agree with
  // hasFeature — otherwise a globally enabled feature works but stays hidden.
  return [...new Set([...globallyEnabledFeatures(), ...grants.map(({ feature }) => feature)])];
}

export async function requireImageFitting(userId: string): Promise<void> {
  if (!(await hasFeature(userId, Feature.IMAGE_FITTING))) {
    throw new ForbiddenError(serverMessage("Image fitting is not enabled for this account."));
  }
}

export async function requireSocialInbox(userId: string): Promise<void> {
  if (!(await hasFeature(userId, Feature.SOCIAL_INBOX))) {
    throw new ForbiddenError(serverMessage("Social inbox is not enabled for this account."));
  }
}

export async function requireFeed(userId: string): Promise<void> {
  if (!(await hasFeature(userId, Feature.FEED))) {
    throw new ForbiddenError(serverMessage("The Feed is not enabled for this account."));
  }
}

export async function requireInstagramAdvanced(userId: string): Promise<void> {
  await requireBigBang(userId);
  if (!(await hasFeature(userId, Feature.INSTAGRAM_ADVANCED))) {
    throw new ForbiddenError(serverMessage("This feature is not enabled for this account."));
  }
}

export async function requireBigBang(userId: string): Promise<void> {
  if (!(await hasFeature(userId, Feature.BIGBANG))) {
    throw new ForbiddenError(serverMessage("This feature is not enabled for this account."));
  }
}
