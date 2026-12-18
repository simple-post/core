// Pure helpers for BIGBANG per-platform ("staggered") scheduling in the
// composer. Times are local wall-clock strings ("yyyy-MM-ddTHH:mm"), the same
// representation the date/time picker uses, keyed by platform. Browser-safe.
import { format } from "date-fns";

import { normalizePlatformId } from "@/components/visual/platforms";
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

export function toWallTime(date: Date): string {
  return format(date, "yyyy-MM-dd'T'HH:mm");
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
export function earliestWallTime(times: PlatformTimes): string | null {
  let best: { wall: string; at: number } | null = null;
  for (const wall of Object.values(times)) {
    const { date, time } = splitWallTime(wall);
    const parsed = parseLocalScheduledDateTime(date, time);
    if (parsed && (best === null || parsed.getTime() < best.at)) best = { wall, at: parsed.getTime() };
  }
  return best?.wall ?? null;
}

/**
 * Turns the composer's schedule inputs into what the API needs. Per-platform
 * times that are all equal collapse to a plain `scheduledFor`, matching how
 * the server stores a post that is not staggered.
 */
export function resolveScheduleTimes(input: {
  accounts: ScheduleAccount[];
  perPlatform: boolean;
  platformTimes: PlatformTimes;
  scheduledDate: string;
  scheduledTime: string;
}): ScheduleResolution {
  const single = parseLocalScheduledDateTime(input.scheduledDate, input.scheduledTime);
  const platforms = distinctPlatforms(input.accounts);
  if (!input.perPlatform || platforms.length < 2) {
    return single ? { kind: "single", scheduledFor: single } : { kind: "invalid", platform: null };
  }

  const times = effectivePlatformTimes(
    platforms,
    input.platformTimes,
    joinWallTime(input.scheduledDate, input.scheduledTime),
  );
  const byPlatform = new Map<string, Date>();
  for (const platform of platforms) {
    const { date, time } = splitWallTime(times[platform]);
    const parsed = parseLocalScheduledDateTime(date, time);
    if (!parsed) return { kind: "invalid", platform };
    byPlatform.set(platform, parsed);
  }

  const distinct = new Set([...byPlatform.values()].map((date) => date.getTime()));
  const earliest = new Date(Math.min(...distinct));
  if (distinct.size === 1) return { kind: "single", scheduledFor: earliest };
  return {
    kind: "staggered",
    earliest,
    accountSchedules: input.accounts.map((account) => ({
      accountId: account.id,
      scheduledFor: byPlatform.get(normalizePlatformId(account.platform))!.toISOString(),
    })),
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
): Record<string, string> {
  const times = effectivePlatformTimes(platforms, platformTimes, fallbackWallTime);
  const errors: Record<string, string> = {};
  for (const platform of platforms) {
    const { date, time } = splitWallTime(times[platform]);
    const error = getLocalScheduledDateTimeError(date, time, now);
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
    platformTimes: Object.fromEntries([...earliestByPlatform].map(([platform, at]) => [platform, toWallTime(at)])),
  };
}

/**
 * Converts a "next slot" API result into composer state: one distinct time
 * becomes the plain schedule, several become per-platform times.
 */
export function scheduleFromNextSlots(platforms: Array<{ platform: string; scheduledFor: string }>): {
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
    platformTimes: Object.fromEntries(entries.map(({ platform, at }) => [platform, toWallTime(at)])),
    earliest: toWallTime(earliest),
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
  now?: Date;
}): Record<string, string> {
  if (!input.perPlatform || !canStaggerPlatforms(input.accounts)) return {};
  return platformTimeErrors(
    distinctPlatforms(input.accounts),
    input.platformTimes,
    joinWallTime(input.scheduledDate, input.scheduledTime),
    input.now,
  );
}
