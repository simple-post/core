import { Feature } from "@prisma/client";

import { getUserFeatures, hasFeature } from "@/lib/features";
import { serverMessage } from "@/lib/i18n/server";
import { ForbiddenError } from "@/lib/utils/errors";
import type { AccountOptionsMap } from "@/types";

/** Instagram options that BIGBANG already includes. The outbound grant adds them for everyone else. */
const BIGBANG_KEYS = new Set(["collaborators", "userTags"]);
const MENTION_KEYS = new Set([
  ...BIGBANG_KEYS,
  "instagramTags",
  "facebookMentions",
  "facebookTags",
  "linkedinMentions",
  "taggedUserIds",
]);

export function tagFor(platform: string) {
  const name = platform.toLowerCase() === "twitter" ? "x" : platform;
  return Feature[("OUTBOUND_MENTIONS_" + name.toUpperCase()) as keyof typeof Feature];
}
export async function allowedPlatforms(owner: string, actor = owner) {
  const grants = await getUserFeatures(owner);
  const caller = actor === owner ? grants : await getUserFeatures(actor);
  return grants
    .filter((tag) => tag.startsWith("OUTBOUND_MENTIONS_") && caller.includes(tag))
    .flatMap((tag) => {
      const p = tag.slice("OUTBOUND_MENTIONS_".length).toLowerCase();
      return p === "x" ? ["x", "twitter"] : [p];
    });
}
export async function allowsPlatform(load: typeof allowedPlatforms, userId: string, platform: string, actor = userId) {
  const grants = await load(userId, actor);
  return grants.includes(platform);
}

/** Runs again when a scheduled post is published, so it must keep accepting options that were allowed on save. */
export async function assertMentionAccess(
  userId: string,
  accounts: { id: string; platform: string }[],
  accountOptions: AccountOptionsMap | undefined,
) {
  const used = accounts.flatMap(({ id, platform }) =>
    Object.entries(accountOptions?.[id] ?? {})
      .filter(([key, value]) => MENTION_KEYS.has(key) && Array.isArray(value) && value.length > 0)
      .map(([key]) => ({ key, platform })),
  );
  if (used.length === 0) return;
  const platforms = await allowedPlatforms(userId);
  const denied = used.filter(({ platform }) => !platforms.includes(platform));
  if (denied.length === 0) return;
  if (
    denied.every(({ key, platform }) => platform === "instagram" && BIGBANG_KEYS.has(key)) &&
    (await hasFeature(userId, Feature.BIGBANG))
  )
    return;
  throw new ForbiddenError(serverMessage("This feature is not enabled for this account."));
}
