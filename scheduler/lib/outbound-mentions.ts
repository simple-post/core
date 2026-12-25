import { Feature } from "@prisma/client";

import { engagementPlatforms } from "@/lib/engagement";
import { hasFeature } from "@/lib/features";
import { serverMessage } from "@/lib/i18n/server";
import { BadRequestError, ForbiddenError } from "@/lib/utils/errors";
import type { AccountOptionsMap } from "@/types";

/** Instagram options that BIGBANG already includes. ENGAGEMENT_ADVANCED adds them for everyone else. */
const BIGBANG_KEYS = new Set(["collaborators", "userTags"]);
const MENTION_KEYS = new Set([
  ...BIGBANG_KEYS,
  "instagramTags",
  "facebookMentions",
  "facebookTags",
  "linkedinMentions",
  "taggedUserIds",
]);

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
  const platforms = await engagementPlatforms(userId);
  const denied = used.filter(({ platform }) => !platforms.includes(platform));
  // Without the grant these options do not exist, so the answer must not describe a feature.
  const unknown = denied.find(({ key }) => !BIGBANG_KEYS.has(key));
  if (unknown) throw new BadRequestError(`Unknown account option: ${unknown.key}`);
  if (denied.some(({ platform }) => platform === "instagram") && !(await hasFeature(userId, Feature.BIGBANG)))
    throw new ForbiddenError(
      serverMessage("Instagram photo Stories and extra publishing options are not enabled for this account."),
    );
}
