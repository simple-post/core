// Browser-safe slot scopes. The schedule widget imports calendar helpers that
// use this module, so it must not import hooks or other application services.
import type { PostingSlotConfig } from "@/lib/posting-slots/occurrences";

export type SlotSource = "category_account" | "category" | "account" | "general";

export interface PostingSlotScopeConfig {
  accountId: string | null;
  categoryId: string | null;
  slots: PostingSlotConfig[];
}

/** Resolve a post's effective slots for one account (mirrors the server order). */
export function resolveEffectiveSlotsClient(
  scopes: PostingSlotScopeConfig[],
  categoryId: string | null,
  accountId: string | null,
): { slots: PostingSlotConfig[]; source: SlotSource } | null {
  const find = (category: string | null, account: string | null) =>
    scopes.find(
      (scope) =>
        scope.categoryId === category &&
        scope.accountId === account &&
        scope.slots.some((slot) => slot.weekdays.length > 0),
    );
  const order: Array<[string | null, string | null, SlotSource]> = [
    ...(categoryId && accountId ? [[categoryId, accountId, "category_account"] as [string, string, SlotSource]] : []),
    ...(categoryId ? [[categoryId, null, "category"] as [string, null, SlotSource]] : []),
    ...(accountId ? [[null, accountId, "account"] as [null, string, SlotSource]] : []),
    [null, null, "general"],
  ];
  for (const [category, account, source] of order) {
    const scope = find(category, account);
    if (scope) return { slots: scope.slots, source };
  }
  return null;
}
