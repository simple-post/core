// Pure helpers that turn posts and posting-slot scopes into calendar entries.
// BIGBANG only: staggered posts expand into one entry per distinct time and
// slot markers may be platform specific. No React, no network.
import type { CalendarPostData, DayEntry } from "@/components/visual/schedule-calendar";
import { resolveEffectiveSlotsClient, type PostingSlotScopeConfig } from "@/hooks/use-scheduling";
import { dayKey } from "@/lib/calendar-range";
import { type PostingSlotConfig, getSlotOccurrencesInRange, slotOccurrenceKey } from "@/lib/posting-slots/occurrences";

export type SlotScope = PostingSlotScopeConfig;

/** Slot markers to draw: general slots plus per-platform overrides. */
export interface SlotMarkerSet {
  general: PostingSlotConfig[];
  platforms: { platform: string; slots: PostingSlotConfig[] }[];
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
 * - No category filter (or "none"): the general slots plus every platform override.
 * - Category filter: the category's effective slots, resolved for each platform
 *   of the connected accounts (falling back to general).
 */
export function computeSlotMarkerSet({
  scopes,
  categoryFilter,
  accountPlatforms,
}: {
  scopes: SlotScope[];
  categoryFilter: string | null | undefined;
  accountPlatforms: string[];
}): SlotMarkerSet {
  const categoryId = categoryFilter && categoryFilter !== "none" ? categoryFilter : null;

  if (!categoryId) {
    const general = scopes.find((scope) => scope.categoryId === null && scope.platform === null);
    return {
      general: hasActiveSlot(general) ? general.slots : [],
      platforms: scopes
        .filter((scope) => scope.categoryId === null && scope.platform !== null && hasActiveSlot(scope))
        .map((scope) => ({ platform: normalizeCalendarPlatform(scope.platform as string), slots: scope.slots })),
    };
  }

  const platforms = [...new Set(accountPlatforms.map((platform) => normalizeCalendarPlatform(platform)))];
  if (platforms.length === 0) {
    return { general: resolveEffectiveSlotsClient(scopes, categoryId, null)?.slots ?? [], platforms: [] };
  }

  const general: PostingSlotConfig[] = [];
  const specific: SlotMarkerSet["platforms"] = [];
  const seenGeneral = new Set<PostingSlotConfig[]>();
  for (const platform of platforms) {
    const resolved = resolveEffectiveSlotsClient(scopes, categoryId, platform);
    if (!resolved) continue;
    if (resolved.source === "category_platform" || resolved.source === "platform") {
      specific.push({ platform, slots: resolved.slots });
    } else if (!seenGeneral.has(resolved.slots)) {
      seenGeneral.add(resolved.slots);
      general.push(...resolved.slots);
    }
  }
  return { general, platforms: specific };
}

export function hasSlotMarkers(markers: SlotMarkerSet): boolean {
  return markers.general.length > 0 || markers.platforms.length > 0;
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
    return { time, post: { ...base, platforms, status } };
  });
}

/**
 * Group instances by minute and add slot markers.
 * - A general slot is filled by any entry at that minute.
 * - A platform slot is filled only by an entry that contains that platform at
 *   that minute; otherwise an open marker carrying the platform is added.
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
  const platformsAtMinute = new Map<string, Set<string>>();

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
    const present = platformsAtMinute.get(key) ?? new Set<string>();
    for (const platform of post.platforms ?? []) present.add(normalizeCalendarPlatform(platform));
    platformsAtMinute.set(key, present);
  }

  const platformSlots = new Map<string, { time: Date; platforms: string[] }>();
  for (const { platform, slots } of markers.platforms) {
    for (const occurrence of getSlotOccurrencesInRange(slots, rangeStart, rangeEnd)) {
      const key = slotOccurrenceKey(occurrence);
      const slot = platformSlots.get(key) ?? { time: occurrence, platforms: [] };
      if (!slot.platforms.includes(platform)) slot.platforms.push(platform);
      platformSlots.set(key, slot);
    }
  }
  for (const [key, { time, platforms }] of platformSlots) {
    const present = platformsAtMinute.get(key);
    const open = platforms.filter((platform) => !present?.has(platform));
    const existing = entryByKey.get(key);
    if (open.length < platforms.length && existing) existing.isSlot = true;
    // An open general marker at the same minute already offers the time.
    if (open.length === 0 || (existing?.isSlot && existing.posts.length === 0)) continue;
    addEntry({
      key: `${key}|${open.join(",")}`,
      slotKey: key,
      slotPlatforms: open,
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
  platforms?: string[];
  scheduledFor?: Date | string | null;
  accountIds?: string[];
  accountSchedules?: { accountId: string; scheduledFor: Date | string }[];
  accountResults?: Record<string, { success: boolean }> | null;
  errorDetails?: { retryAccountIds?: unknown } | null;
  category?: { name: string; color: string } | null;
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
  if (!bigbang) return item.scheduledFor ? [{ time: toDate(item.scheduledFor), post: base }] : [];
  if (item.category) base = { ...base, categoryColor: item.category.color, categoryName: item.category.name };
  return expandPostInstances(item, base, platformByAccount);
}

/** Scopes including the general one even if the server sent only `slots`. */
export function scopesWithGeneral(slots: PostingSlotConfig[], scopes: SlotScope[]): SlotScope[] {
  const hasGeneral = scopes.some((scope) => scope.platform === null && scope.categoryId === null);
  return hasGeneral || slots.length === 0 ? scopes : [{ platform: null, categoryId: null, slots }, ...scopes];
}
