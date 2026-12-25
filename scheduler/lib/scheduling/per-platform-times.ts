// Pure helpers for BIGBANG per-platform ("staggered") scheduling in the
// composer. Times are local wall-clock strings ("yyyy-MM-ddTHH:mm"), the same
// representation the date/time picker uses, keyed by platform. Browser-safe.
// Every helper that reads or writes wall times takes an optional `timeZone`; the
// web composers omit it and use the browser's, the MCP App passes its own.
import { format } from "date-fns";

import { normalizePlatformId } from "@/components/visual/platforms";
import { localMinuteKey } from "@/lib/posting-slots/timezone";
import { getLocalScheduledDateTimeError, parseLocalScheduledDateTime } from "@/lib/validations/scheduled-time";

export type PlatformTimes = Record<string, string>;

export interface ScheduleAccount {
  id: string;
  platform: string;
}

export interface AccountScheduleEntry {
  accountId: string;
  scheduledFor: string;
}

export type ScheduleResolution =
  | { kind: "single"; scheduledFor: Date }
  | { kind: "staggered"; accountSchedules: AccountScheduleEntry[]; earliest: Date }
  | { kind: "invalid"; platform: string | null };

export function toWallTime(date: Date, timeZone?: string): string {
  return timeZone ? localMinuteKey(date, timeZone) : format(date, "yyyy-MM-dd'T'HH:mm");
}

export function splitWallTime(value: string): { date: string; time: string } {
  const [date = "", time = ""] = value.split("T");
  return { date, time };
}

export function joinWallTime(date: string, time: string): string {
  return date && time ? `${date}T${time}` : "";
}

/** Distinct platforms of the accounts, in order of first appearance. */
export function distinctPlatforms(accounts: ScheduleAccount[]): string[] {
  return [...new Set(accounts.map((account) => normalizePlatformId(account.platform)))];
}

/** Whether the per-platform time inputs make sense (two or more platforms). */
export function canStaggerPlatforms(accounts: ScheduleAccount[]): boolean {
  return distinctPlatforms(accounts).length >= 2;
}

/** One wall time per platform; platforms without an explicit time take the fallback. */
export function effectivePlatformTimes(
  platforms: string[],
  platformTimes: PlatformTimes,
  fallbackWallTime: string,
): PlatformTimes {
  return Object.fromEntries(platforms.map((platform) => [platform, platformTimes[platform] || fallbackWallTime]));
}

/** The earliest wall time of a set of platform times, or null when none parses. */
export function earliestWallTime(times: PlatformTimes, timeZone?: string): string | null {
  let best: { wall: string; at: number } | null = null;
  for (const wall of Object.values(times)) {
    const { date, time } = splitWallTime(wall);
    const parsed = parseLocalScheduledDateTime(date, time, timeZone);
    if (parsed && (best === null || parsed.getTime() < best.at)) best = { wall, at: parsed.getTime() };
  }
  return best?.wall ?? null;
}

/**
 * What a post being edited had stored. It lets the composer tell an edited
 * time from an untouched one, so saving never rewrites times the user did not
 * change (accounts of one platform may carry different times via API/MCP).
 */
export interface OriginalSchedule {
  /** Stored per-account times of the post. */
  rows: Array<{ accountId: string; scheduledFor: Date | string }>;
  /** Wall time the single date/time inputs started with (the dispatcher pointer). */
  singleWall: string;
  /** Wall time per platform the inputs started with (earliest of its accounts). */
  platformWalls: PlatformTimes;
  /** Whether the per-platform switch started on. */
  perPlatform: boolean;
}

/** The composer's starting point for an existing staggered post; null when it is not staggered. */
export function originalScheduleFromPost(
  accounts: ScheduleAccount[],
  schedules: Array<{ accountId: string; scheduledFor: Date | string }> | undefined | null,
  pointer: Date | string | null | undefined,
  timeZone?: string,
): OriginalSchedule | null {
  if (!schedules?.length) return null;
  const prefill = platformTimesFromSchedules(accounts, schedules, timeZone);
  return {
    rows: schedules,
    singleWall: pointer ? toWallTime(new Date(pointer), timeZone) : "",
    platformWalls: prefill.platformTimes,
    perPlatform: prefill.perPlatform,
  };
}

/** Accounts whose time can still change: those that have not published yet. */
export function unlockedAccounts(
  accounts: ScheduleAccount[],
  lockedAccountIds: ReadonlySet<string> | undefined,
): ScheduleAccount[] {
  return lockedAccountIds?.size ? accounts.filter((account) => !lockedAccountIds.has(account.id)) : accounts;
}

/** Accounts of a staggered post that already published; the server keeps their times. */
export function publishedAccountIds(
  post: {
    accountSchedules?: unknown[] | null;
    accountResults?: Record<string, { success: boolean }> | null;
  } | null,
): Set<string> {
  if (!post?.accountSchedules?.length) return new Set();
  return new Set(
    Object.entries(post.accountResults ?? {}).flatMap(([accountId, result]) => (result?.success ? [accountId] : [])),
  );
}

/**
 * Turns the composer's schedule inputs into what the API needs. Per-platform
 * times that are all equal collapse to a plain `scheduledFor`, matching how
 * the server stores a post that is not staggered.
 *
 * Accounts that already published (`lockedAccountIds`) are left out: they are
 * neither validated nor submitted, the server keeps their times. With an
 * `original` schedule, accounts whose platform time (or the single time) was
 * not edited keep their stored time instead of the platform's representative one.
 */
export function resolveScheduleTimes(input: {
  accounts: ScheduleAccount[];
  perPlatform: boolean;
  platformTimes: PlatformTimes;
  scheduledDate: string;
  scheduledTime: string;
  lockedAccountIds?: ReadonlySet<string>;
  original?: OriginalSchedule | null;
  timeZone?: string;
}): ScheduleResolution {
  const accounts = unlockedAccounts(input.accounts, input.lockedAccountIds);
  const singleWall = joinWallTime(input.scheduledDate, input.scheduledTime);
  const single = parseLocalScheduledDateTime(input.scheduledDate, input.scheduledTime, input.timeZone);
  const platforms = distinctPlatforms(accounts);
  const staggering = input.perPlatform && platforms.length >= 2;
  const original = input.original ?? null;
  const originalTime = new Map(
    (original?.rows ?? []).map((row) => [row.accountId, new Date(row.scheduledFor)] as const),
  );
  // Switching the per-platform toggle off is an explicit request for one time.
  const singleEdited =
    !original ||
    singleWall !== original.singleWall ||
    (original.perPlatform && !input.perPlatform && platforms.length >= 2);

  const platformWall = (platform: string) => input.platformTimes[platform] || singleWall;
  const times: Array<{ accountId: string; platform: string; at: Date }> = [];
  for (const account of accounts) {
    const platform = normalizePlatformId(account.platform);
    const stored = originalTime.get(account.id);
    const storedValid = stored && !Number.isNaN(stored.getTime()) ? stored : undefined;
    if (staggering) {
      if (storedValid && original && platformWall(platform) === original.platformWalls[platform]) {
        times.push({ accountId: account.id, platform, at: storedValid });
        continue;
      }
      const { date, time } = splitWallTime(platformWall(platform));
      const parsed = parseLocalScheduledDateTime(date, time, input.timeZone);
      if (!parsed) return { kind: "invalid", platform };
      times.push({ accountId: account.id, platform, at: parsed });
    } else if (storedValid && !singleEdited) {
      times.push({ accountId: account.id, platform, at: storedValid });
    } else {
      if (!single) return { kind: "invalid", platform: null };
      times.push({ accountId: account.id, platform, at: single });
    }
  }
  if (times.length === 0)
    return single ? { kind: "single", scheduledFor: single } : { kind: "invalid", platform: null };

  const distinct = new Set(times.map(({ at }) => at.getTime()));
  const earliest = new Date(Math.min(...distinct));
  if (distinct.size === 1) return { kind: "single", scheduledFor: earliest };
  return {
    kind: "staggered",
    earliest,
    accountSchedules: times.map(({ accountId, at }) => ({ accountId, scheduledFor: at.toISOString() })),
  };
}

/**
 * Per-platform validation messages (the raw messages of the single-time
 * validation) for the platforms whose time is missing, invalid or in the past.
 */
export function platformTimeErrors(
  platforms: string[],
  platformTimes: PlatformTimes,
  fallbackWallTime: string,
  now: Date = new Date(),
  timeZone?: string,
): Record<string, string> {
  const times = effectivePlatformTimes(platforms, platformTimes, fallbackWallTime);
  const errors: Record<string, string> = {};
  for (const platform of platforms) {
    const { date, time } = splitWallTime(times[platform]);
    const error = getLocalScheduledDateTimeError(date, time, now, timeZone);
    if (error) errors[platform] = error;
  }
  return errors;
}

/**
 * Prefill for editing: derives per-platform times from a post's per-account
 * schedules. A platform with several accounts takes its earliest time.
 * `perPlatform` is true only when at least two distinct times exist.
 */
export function platformTimesFromSchedules(
  accounts: ScheduleAccount[],
  schedules: Array<{ accountId: string; scheduledFor: Date | string }> | undefined | null,
  timeZone?: string,
): { perPlatform: boolean; platformTimes: PlatformTimes } {
  const platformByAccount = new Map(accounts.map((account) => [account.id, normalizePlatformId(account.platform)]));
  const earliestByPlatform = new Map<string, Date>();
  const instants = new Set<number>();
  for (const schedule of schedules ?? []) {
    const platform = platformByAccount.get(schedule.accountId);
    const at = new Date(schedule.scheduledFor);
    if (!platform || Number.isNaN(at.getTime())) continue;
    instants.add(at.getTime());
    const current = earliestByPlatform.get(platform);
    if (!current || at.getTime() < current.getTime()) earliestByPlatform.set(platform, at);
  }
  return {
    perPlatform: instants.size >= 2 && earliestByPlatform.size >= 2,
    platformTimes: Object.fromEntries(
      [...earliestByPlatform].map(([platform, at]) => [platform, toWallTime(at, timeZone)]),
    ),
  };
}

/**
 * Converts a "next slot" API result into composer state: one distinct time
 * becomes the plain schedule, several become per-platform times.
 */
export function scheduleFromNextSlots(
  platforms: Array<{ platform: string; scheduledFor: string }>,
  timeZone?: string,
): {
  perPlatform: boolean;
  platformTimes: PlatformTimes;
  earliest: string;
} | null {
  const entries = platforms
    .map(({ platform, scheduledFor }) => ({ platform, at: new Date(scheduledFor) }))
    .filter(({ at }) => !Number.isNaN(at.getTime()));
  if (entries.length === 0) return null;
  const earliest = entries.reduce((min, entry) => (entry.at.getTime() < min.getTime() ? entry.at : min), entries[0].at);
  return {
    perPlatform: new Set(entries.map(({ at }) => at.getTime())).size > 1,
    platformTimes: Object.fromEntries(entries.map(({ platform, at }) => [platform, toWallTime(at, timeZone)])),
    earliest: toWallTime(earliest, timeZone),
  };
}

/**
 * Validation messages for the per-platform times of a schedule that is
 * actually staggered (per-platform on, two or more platforms); empty otherwise.
 */
export function staggeredScheduleErrors(input: {
  accounts: ScheduleAccount[];
  perPlatform: boolean;
  platformTimes: PlatformTimes;
  scheduledDate: string;
  scheduledTime: string;
  /** Accounts that already published are not validated. */
  lockedAccountIds?: ReadonlySet<string>;
  now?: Date;
  timeZone?: string;
}): Record<string, string> {
  const accounts = unlockedAccounts(input.accounts, input.lockedAccountIds);
  if (!input.perPlatform || !canStaggerPlatforms(accounts)) return {};
  return platformTimeErrors(
    distinctPlatforms(accounts),
    input.platformTimes,
    joinWallTime(input.scheduledDate, input.scheduledTime),
    input.now,
    input.timeZone,
  );
}
