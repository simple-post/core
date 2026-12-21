import { Feature } from "@prisma/client";

import { hasFeature } from "@/lib/features";
import { serverMessage } from "@/lib/i18n/server";
import { ForbiddenError } from "@/lib/utils/errors";

/**
 * Advanced scheduling (scoped posting slots, post categories, per-account
 * times, "next slot") is a private pilot gated by `Feature.BIGBANG`. Users
 * without it keep today's behaviour exactly.
 */
export async function isBigBangEnabled(userId: string): Promise<boolean> {
  return hasFeature(userId, Feature.BIGBANG);
}

export async function requireBigBangScheduling(userId: string): Promise<void> {
  if (!(await isBigBangEnabled(userId))) {
    throw new ForbiddenError(serverMessage("Advanced scheduling is not enabled for this account."));
  }
}

/**
 * The `category` list/calendar filter (`<id>` or `none`). Only BIGBANG users
 * can have categories, so for everyone else the parameter is ignored and the
 * response is exactly what it was before the feature existed.
 */
export async function categoryFilterFromSearchParams(
  userId: string,
  searchParams: URLSearchParams,
): Promise<string | undefined> {
  const value = searchParams.get("category")?.trim();
  if (!value || value.length > 100) return undefined;
  return (await isBigBangEnabled(userId)) ? value : undefined;
}
