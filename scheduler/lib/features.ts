import { Feature, type Prisma } from "@prisma/client";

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
  const configured = process.env.GLOBAL_FEATURES;
  if (!configured) return new Set();

  // The personal video editor pilot requires a user_feature row even if listed in GLOBAL_FEATURES.
  const grantOnly = new Set<Feature>([Feature.VIDEO_EDITOR]);
  const known = new Set<string>(Object.values(Feature).filter((feature) => !grantOnly.has(feature)));
  return new Set(
    configured
      .split(",")
      .map((name) => name.trim().toUpperCase())
      .filter((name): name is Feature => known.has(name)),
  );
}

/** User relation predicate for background jobs that run without an authenticated session. */
export function usersWithFeature(feature: Feature) {
  return globallyEnabledFeatures().has(feature) ? {} : { features: { some: { feature } } };
}

async function hasOwnGrant(userId: string, feature: Feature): Promise<boolean> {
  if (globallyEnabledFeatures().has(feature)) return true;

  const grant = await prisma.userFeature.findUnique({
    where: { userId_feature: { userId, feature } },
    select: { userId: true },
  });
  return grant !== null;
}

/** A workspace takes part in the team beta while its current owner holds the grant. */
export const grantedTeamWorkspace = {
  creator: { features: { some: { feature: Feature.TEAM_WORKSPACES } } },
} satisfies Prisma.TeamWorkspaceWhereInput;

/**
 * Invited people use the team beta through the workspace that invited them, so
 * only workspace owners need a user_feature row. Membership counts once the
 * invitation is accepted; before that, an unexpired invitation to the verified
 * email lets the person see and accept it. Revoking the owner's grant closes
 * the workspace for everyone in it on their next request.
 */
async function joinsGrantedWorkspace(userId: string): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      email: true,
      emailVerified: true,
      teamMemberships: { where: { workspace: grantedTeamWorkspace }, select: { workspaceId: true }, take: 1 },
    },
  });
  if (!user) return false;
  if (user.teamMemberships.length > 0) return true;
  if (!user.emailVerified) return false;
  const invite = await prisma.teamInvite.findFirst({
    where: { email: user.email.toLowerCase(), expiresAt: { gt: new Date() }, workspace: grantedTeamWorkspace },
    select: { id: true },
  });
  return invite !== null;
}

export async function hasFeature(userId: string, feature: Feature): Promise<boolean> {
  if (await hasOwnGrant(userId, feature)) return true;
  return feature === Feature.TEAM_WORKSPACES && joinsGrantedWorkspace(userId);
}

/** Only accounts granted the team beta (or everyone, once it is global) can create workspaces. */
export async function canCreateTeamWorkspace(userId: string): Promise<boolean> {
  return hasOwnGrant(userId, Feature.TEAM_WORKSPACES);
}

export async function getUserFeatures(userId: string): Promise<Feature[]> {
  const grants = await prisma.userFeature.findMany({
    where: { userId },
    select: { feature: true },
  });
  // The UI reads this to decide which controls to show, so it has to agree with
  // hasFeature — otherwise a globally enabled feature works but stays hidden.
  const features = new Set([...globallyEnabledFeatures(), ...grants.map(({ feature }) => feature)]);
  if (!features.has(Feature.TEAM_WORKSPACES) && (await joinsGrantedWorkspace(userId)))
    features.add(Feature.TEAM_WORKSPACES);
  return [...features];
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
