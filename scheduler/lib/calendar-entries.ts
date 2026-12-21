// Pure helpers that turn posts and posting-slot scopes into calendar entries.
// BIGBANG only: staggered posts expand into one entry per distinct time and
// slot markers may be platform specific. No React, no network.
import type { CalendarPostData, DayEntry } from "@/components/visual/schedule-calendar";
import { dayKey } from "@/lib/calendar-range";
import { resolveEffectiveSlotsClient, type PostingSlotScopeConfig } from "@/lib/posting-slots/client-scopes";
import { type PostingSlotConfig, getSlotOccurrencesInRange, slotOccurrenceKey } from "@/lib/posting-slots/occurrences";

export type SlotScope = PostingSlotScopeConfig;

/** Slot markers to draw: general slots plus per-account overrides. */
export interface SlotMarkerSet {
  general: PostingSlotConfig[];
  accounts: { accountId: string; platform: string; slots: PostingSlotConfig[] }[];
}

export function normalizeCalendarPlatform(platform: string): string {
  const id = platform.toLowerCase();
  return id === "twitter" ? "x" : id;
}

function hasActiveSlot(scope: SlotScope | undefined): scope is SlotScope {
  return !!scope && scope.slots.some((slot) => slot.weekdays.length > 0);
}

/**
 * Which slot markers to draw.
 * - No category filter (or "none"): the general slots plus every account override.
 * - Category filter: the category's effective slots, resolved for each connected
 *   account (falling back to general).
 */
export function computeSlotMarkerSet({
  scopes,
  categoryFilter,
  accounts,
}: {
  scopes: SlotScope[];
  categoryFilter: string | null | undefined;
  accounts: Array<{ id: string; platform: string }>;
}): SlotMarkerSet {
  const categoryId = categoryFilter && categoryFilter !== "none" ? categoryFilter : null;

  if (!categoryId) {
    const general = scopes.find((scope) => scope.categoryId === null && scope.accountId === null);
    return {
      general: hasActiveSlot(general) ? general.slots : [],
      accounts: scopes
        .filter((scope) => scope.categoryId === null && scope.accountId !== null && hasActiveSlot(scope))
        .map((scope) => ({
          accountId: scope.accountId as string,
          platform: normalizeCalendarPlatform(
            accounts.find((account) => account.id === scope.accountId)?.platform ?? "",
          ),
          slots: scope.slots,
        })),
    };
  }

  if (accounts.length === 0) {
    return { general: resolveEffectiveSlotsClient(scopes, categoryId, null)?.slots ?? [], accounts: [] };
  }

  const general: PostingSlotConfig[] = [];
  const specific: SlotMarkerSet["accounts"] = [];
  const seenGeneral = new Set<PostingSlotConfig[]>();
  for (const account of accounts) {
    const resolved = resolveEffectiveSlotsClient(scopes, categoryId, account.id);
    if (!resolved) continue;
    if (resolved.source === "category_account" || resolved.source === "account") {
      specific.push({
        accountId: account.id,
        platform: normalizeCalendarPlatform(account.platform),
        slots: resolved.slots,
      });
    } else if (!seenGeneral.has(resolved.slots)) {
      seenGeneral.add(resolved.slots);
      general.push(...resolved.slots);
    }
  }
  return { general, accounts: specific };
}

export function hasSlotMarkers(markers: SlotMarkerSet): boolean {
  return markers.general.length > 0 || markers.accounts.length > 0;
}

/** Post as drawn in the calendar plus the minute it is drawn at. */
export interface CalendarPostInstance {
  time: Date;
  post: CalendarPostData;
}

interface CalendarSourcePost {
  id: string;
  status: string;
  scheduledFor?: Date | string | null;
  accountSchedules?: { accountId: string; scheduledFor: Date | string }[];
  accountResults?: Record<string, { success: boolean }> | null;
  /** `retryAccountIds` lists accounts that wait for an automatic retry (not a terminal failure). */
  errorDetails?: { retryAccountIds?: unknown } | null;
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

/**
 * Entries a post contributes to the calendar. A plain post is one entry at its
 * scheduled time with all platforms. A staggered post (accountSchedules)
 * yields one entry per distinct minute, showing only that minute's platforms,
 * all pointing at the same post. `base` is the post as it renders when it is
 * not split.
 */
export function expandPostInstances(
  source: CalendarSourcePost,
  base: CalendarPostData,
  platformByAccount: ReadonlyMap<string, string>,
): CalendarPostInstance[] {
  const schedules = source.accountSchedules ?? [];
  if (schedules.length === 0) {
    return source.scheduledFor ? [{ time: toDate(source.scheduledFor), post: base }] : [];
  }

  const groups = new Map<string, { time: Date; accountIds: string[] }>();
  for (const schedule of schedules) {
    const time = toDate(schedule.scheduledFor);
    if (!Number.isFinite(time.getTime())) continue;
    const key = slotOccurrenceKey(time);
    const group = groups.get(key) ?? { time, accountIds: [] };
    group.accountIds.push(schedule.accountId);
    groups.set(key, group);
  }

  return [...groups.values()].map(({ time, accountIds }) => {
    const platforms = [
      ...new Set(
        accountIds
          .flatMap((id) => platformByAccount.get(id) ?? [])
          .map((platform) => normalizeCalendarPlatform(platform)),
      ),
    ];
    let status = base.status;
    if (source.accountResults && (status === "scheduled" || status === "pending")) {
      // Only a terminal failure fails the group; an account awaiting its
      // deferred retry, or one not attempted yet, still counts as scheduled.
      const retrying = new Set(
        Array.isArray(source.errorDetails?.retryAccountIds) ? (source.errorDetails.retryAccountIds as string[]) : [],
      );
      const results = accountIds.map((id) => source.accountResults?.[id]);
      if (results.some((result, index) => result && !result.success && !retrying.has(accountIds[index])))
        status = "failed";
      else if (results.every((result) => result?.success)) status = "published";
    }
    return { time, post: { ...base, platforms, accountIds, status } };
  });
}

/**
 * Group instances by minute and add slot markers.
 * - A general slot is filled by any entry at that minute.
 * - An account slot is filled only by an entry for that account at that
 *   minute; otherwise an open marker carrying the account's platform is added.
 * Entries are sorted by time within each day.
 */
export function buildCalendarEntries({
  instances,
  markers,
  rangeStart,
  rangeEnd,
}: {
  instances: CalendarPostInstance[];
  markers: SlotMarkerSet;
  rangeStart: Date;
  rangeEnd: Date;
}): Map<string, DayEntry[]> {
  const byDay = new Map<string, DayEntry[]>();
  const entryByKey = new Map<string, DayEntry>();
  const accountsAtMinute = new Map<string, Set<string>>();

  const addEntry = (entry: DayEntry) => {
    entryByKey.set(entry.key, entry);
    const key = dayKey(entry.time);
    const dayEntries = byDay.get(key) ?? [];
    dayEntries.push(entry);
    byDay.set(key, dayEntries);
  };

  for (const occurrence of getSlotOccurrencesInRange(markers.general, rangeStart, rangeEnd)) {
    addEntry({ key: slotOccurrenceKey(occurrence), time: occurrence, isSlot: true, posts: [] });
  }

  for (const { time, post } of instances) {
    const key = slotOccurrenceKey(time);
    const existing = entryByKey.get(key);
    if (existing) existing.posts.push(post);
    else addEntry({ key, time, isSlot: false, posts: [post] });
    const present = accountsAtMinute.get(key) ?? new Set<string>();
    for (const accountId of post.accountIds ?? []) present.add(accountId);
    // Team posts name platforms but not accounts. An account slot of that
    // platform is filled when the post has no account ids.
    if ((post.accountIds ?? []).length === 0) {
      for (const platform of post.platforms ?? []) present.add(`platform:${normalizeCalendarPlatform(platform)}`);
    }
    accountsAtMinute.set(key, present);
  }

  const accountSlots = new Map<string, { time: Date; accounts: SlotMarkerSet["accounts"] }>();
  for (const account of markers.accounts) {
    for (const occurrence of getSlotOccurrencesInRange(account.slots, rangeStart, rangeEnd)) {
      const key = slotOccurrenceKey(occurrence);
      const slot = accountSlots.get(key) ?? { time: occurrence, accounts: [] };
      if (!slot.accounts.some((item) => item.accountId === account.accountId)) slot.accounts.push(account);
      accountSlots.set(key, slot);
    }
  }
  for (const [key, { time, accounts }] of accountSlots) {
    const present = accountsAtMinute.get(key);
    const open = accounts.filter(
      (account) => !present?.has(account.accountId) && !present?.has(`platform:${account.platform}`),
    );
    const existing = entryByKey.get(key);
    if (open.length < accounts.length && existing) existing.isSlot = true;
    // An open general marker at the same minute already offers the time.
    if (open.length === 0 || (existing?.isSlot && existing.posts.length === 0)) continue;
    addEntry({
      key: `${key}|${open.map((account) => account.accountId).join(",")}`,
      slotKey: key,
      slotPlatforms: open.map((account) => account.platform).filter(Boolean),
      slotAccountIds: open.map((account) => account.accountId),
      time,
      isSlot: true,
      posts: [],
    });
  }

  for (const dayEntries of byDay.values()) {
    dayEntries.sort((left, right) => left.time.getTime() - right.time.getTime());
  }
  return byDay;
}

/** A post, or an external marker, as delivered by the calendar endpoint. */
export type CalendarFeedItem = Omit<CalendarPostData, "platforms"> & {
  publishedAt?: Date | string | null;
  platforms?: string[];
  scheduledFor?: Date | string | null;
  accountIds?: string[];
  accountSchedules?: { accountId: string; scheduledFor: Date | string }[];
  accountResults?: Record<string, { success: boolean }> | null;
  errorDetails?: { retryAccountIds?: unknown } | null;
  category?: { paused?: boolean; name: string; color: string } | null;
};

/**
 * Calendar instances for one feed item. Without `bigbang` this is exactly the
 * single entry at `scheduledFor` that the calendar always drew.
 */
export function toCalendarInstances(
  item: CalendarFeedItem,
  platformByAccount: ReadonlyMap<string, string>,
  bigbang: boolean,
): CalendarPostInstance[] {
  let base: CalendarPostData = item.accountIds
    ? { ...item, platforms: item.accountIds.flatMap((id) => platformByAccount.get(id) ?? []) }
    : item;
  if (item.status === "published" && item.publishedAt && !item.accountSchedules?.length)
    return [{ time: toDate(item.publishedAt), post: base }];
  if (!bigbang) return item.scheduledFor ? [{ time: toDate(item.scheduledFor), post: base }] : [];
  if (item.category)
    base = {
      ...base,
      categoryPaused: item.category.paused,
      categoryColor: item.category.color,
      categoryName: item.category.name,
    };
  return expandPostInstances(item, base, platformByAccount);
}

/** Scopes including the general one even if the server sent only `slots`. */
export function scopesWithGeneral(slots: PostingSlotConfig[], scopes: SlotScope[]): SlotScope[] {
  const hasGeneral = scopes.some((scope) => scope.accountId === null && scope.categoryId === null);
  return hasGeneral || slots.length === 0 ? scopes : [{ accountId: null, categoryId: null, slots }, ...scopes];
}
