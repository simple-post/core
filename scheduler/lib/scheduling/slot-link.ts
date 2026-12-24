// Calendar open-slot links and the composer prefill they carry. Browser-safe.
//
// Without advanced scheduling the link is exactly `/schedule?slot=<minute>`.
// With it, a platform-specific marker (or a dashboard category filter) also
// carries the category and the platforms the slot is for, so the composer can
// preselect them.
import { normalizePlatformId } from "@/components/visual/platforms";

export interface SlotPrefill {
  /** Category to preselect, or null. */
  category: string | null;
  /** Normalized platform ids whose accounts to preselect. */
  platforms: string[];
  /** Specific accounts to preselect. Wins over platforms. */
  accountIds: string[];
}

export function slotCreateHref({
  slotId,
  platforms,
  accountIds,
  category,
  bigbang,
}: {
  slotId: string;
  /** Platforms of an account-specific marker; empty for a general one. */
  platforms?: string[];
  /** Accounts the marker is for. Preferred over platforms when opening the composer. */
  accountIds?: string[];
  /** The dashboard's category filter: a category id, "none" or nothing. */
  category?: string | null;
  bigbang: boolean;
}): string {
  const base = `/schedule?slot=${slotId}`;
  if (!bigbang) return base;
  const categoryId = category && category !== "none" ? category : null;
  const markerAccounts = [...new Set((accountIds ?? []).filter(Boolean))];
  const markerPlatforms = [...new Set((platforms ?? []).map((platform) => normalizePlatformId(platform)))];
  if (markerAccounts.length === 0 && markerPlatforms.length === 0 && !categoryId) return base;
  return (
    base +
    (categoryId ? `&category=${encodeURIComponent(categoryId)}` : "") +
    (markerAccounts.length > 0
      ? `&accounts=${markerAccounts.map((accountId) => encodeURIComponent(accountId)).join(",")}`
      : "") +
    (markerAccounts.length === 0 && markerPlatforms.length > 0
      ? `&platforms=${markerPlatforms.map((platform) => encodeURIComponent(platform)).join(",")}`
      : "")
  );
}

/** Reads `category` and `platforms` from the composer URL. */
export function parseSlotPrefill(read: (name: string) => string | null): SlotPrefill {
  const category = read("category")?.trim() || null;
  const platforms = (read("platforms") ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean)
    .map((value) => normalizePlatformId(value));
  const accountIds = (read("accounts") ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  return {
    category: category === "none" ? null : category,
    platforms: [...new Set(platforms)],
    accountIds: [...new Set(accountIds)],
  };
}

/** Accounts of the given platforms, in their original order. */
export function accountIdsForPlatforms(
  accounts: Array<{ id: string; platform: string }>,
  platforms: string[],
): string[] {
  const wanted = new Set(platforms.map((platform) => normalizePlatformId(platform)));
  return accounts.filter((account) => wanted.has(normalizePlatformId(account.platform))).map((account) => account.id);
}

/** Undefined keeps the default selection. An unavailable scoped destination must clear it. */
export function slotDestinations(accounts: Array<{ id: string; platform: string }>, prefill: SlotPrefill) {
  if (prefill.accountIds.length > 0) {
    const available = new Set(accounts.map((account) => account.id));
    return prefill.accountIds.filter((id) => available.has(id));
  }
  return prefill.platforms.length > 0 ? accountIdsForPlatforms(accounts, prefill.platforms) : undefined;
}
