import { Feature } from "@prisma/client";

import { requireInstagramDiscovery, hasFeature } from "@/lib/features";
import { serverMessage } from "@/lib/i18n/server";
import { ForbiddenError } from "@/lib/utils/errors";
import type { AccountOptionsMap, AccountOverridesMap, MediaFile } from "@/types";

const BIGBANG_OPTION_KEYS = [
  "collaborators",
  "userTags",
  "locationId",
  "shareToFeed",
  "coverUrl",
  "thumbOffsetMs",
  "audioName",
  "trialGraduation",
  "aiGenerated",
  "productTags",
  "brandedContentSponsorIds",
  "poll",
  "commentPrompt",
] as const;

function optionIsSet(key: (typeof BIGBANG_OPTION_KEYS)[number], value: unknown): boolean {
  if (value === undefined || value === null || value === "") return false;
  if (key === "aiGenerated" || key === "commentPrompt") return value === true;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

/** Photo Stories and the newer Instagram container fields. Video Stories and Paid Partnership stay available. */
export function instagramPublishingRequiresBigBang(
  accounts: Array<{ id: string; platform: string }>,
  accountOptions: AccountOptionsMap | undefined,
  media: MediaFile[] | undefined,
  accountOverrides?: AccountOverridesMap,
): boolean {
  return accounts.some((account) => {
    if (account.platform.toLowerCase() !== "instagram") return false;
    const options = accountOptions?.[account.id];
    if (!options) return false;
    if (BIGBANG_OPTION_KEYS.some((key) => optionIsSet(key, options[key]))) return true;
    const placement = options.placement;
    const selected = accountOverrides?.[account.id]?.media ?? media ?? [];
    return (placement === "story" || placement === "both") && selected.length === 1 && selected[0]?.type === "image";
  });
}

export async function assertInstagramPublishingAccess(
  userId: string,
  accounts: Array<{ id: string; platform: string }>,
  accountOptions: AccountOptionsMap | undefined,
  media: MediaFile[] | undefined,
  accountOverrides?: AccountOverridesMap,
): Promise<void> {
  if (
    accounts.some(
      (a) =>
        a.platform.toLowerCase() === "instagram" && optionIsSet("productTags", accountOptions?.[a.id]?.productTags),
    )
  )
    await requireInstagramDiscovery(userId);
  if (!instagramPublishingRequiresBigBang(accounts, accountOptions, media, accountOverrides)) return;
  if (await hasFeature(userId, Feature.BIGBANG)) return;
  throw new ForbiddenError(
    serverMessage("Instagram photo Stories and extra publishing options are not enabled for this account."),
  );
}
