import { Feature } from "@prisma/client";

import { hasFeature } from "@/lib/features";
import { serverMessage } from "@/lib/i18n/server";
import { ForbiddenError } from "@/lib/utils/errors";

import { normalizeLinkUtm, type LinkUtm } from "./schema";

export async function requireLinkUtm(userId: string): Promise<void> {
  if (!(await hasFeature(userId, Feature.BIGBANG))) {
    throw new ForbiddenError(serverMessage("Campaign link tracking is not enabled for this account."));
  }
}

/**
 * Resolve the campaign parameters to validate and publish.
 * A provided object requires BIGBANG. Null clears them. Omitted keeps the stored value.
 */
export async function resolveCampaignUtm(
  userId: string,
  incoming: LinkUtm | null | undefined,
  existing?: unknown,
): Promise<LinkUtm | null> {
  if (incoming === undefined) return normalizeLinkUtm(existing);
  if (incoming === null) return null;
  await requireLinkUtm(userId);
  return normalizeLinkUtm(incoming);
}
