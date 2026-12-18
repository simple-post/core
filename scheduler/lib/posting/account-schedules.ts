import { z } from "zod";

import { serverMessage } from "@/lib/i18n/server";
import { BadRequestError } from "@/lib/utils/errors";
import { SCHEDULED_TIME_PAST_MESSAGE } from "@/lib/validations/scheduled-time";
import type { AccountResultsMap } from "@/types";

/**
 * Per-account ("staggered") publish times.
 *
 * A post is staggered iff it has PostAccountSchedule rows: exactly one per
 * account, with at least two distinct times. Post.scheduledFor stays the
 * dispatcher pointer: the earliest time among accounts not attempted yet. A
 * post whose accounts all share one time stores no rows (today's behaviour).
 */

export const MAX_ACCOUNT_SCHEDULES = 50;

export const accountSchedulesSchema = z
  .array(z.object({ accountId: z.string().min(1), scheduledFor: z.iso.datetime() }))
  .max(MAX_ACCOUNT_SCHEDULES);

export interface AccountScheduleRow {
  accountId: string;
  scheduledFor: Date;
}

export interface AccountSchedulePlan {
  /** Dispatcher pointer (earliest unattempted time); null for drafts. */
  scheduledFor: Date | null;
  /** Rows to persist. Empty = not staggered. */
  rows: AccountScheduleRow[];
}

export function parseAccountScheduleEntries(
  entries: Array<{ accountId: string; scheduledFor: string }>,
): AccountScheduleRow[] {
  return entries.map((entry) => {
    const scheduledFor = new Date(entry.scheduledFor);
    if (Number.isNaN(scheduledFor.getTime())) {
      throw new BadRequestError(
        serverMessage("accountSchedules times must be valid ISO 8601 datetimes."),
        "INVALID_SCHEDULED_TIME",
      );
    }
    return { accountId: entry.accountId, scheduledFor };
  });
}

function earliest(rows: AccountScheduleRow[]): Date | null {
  return rows.reduce<Date | null>(
    (min, row) => (min === null || row.scheduledFor.getTime() < min.getTime() ? row.scheduledFor : min),
    null,
  );
}

/** Earliest time among accounts with no entry in `accountResults`; null when none are left. */
export function nextStaggeredScheduledFor(
  rows: AccountScheduleRow[],
  accountResults: AccountResultsMap | null | undefined,
): Date | null {
  return earliest(rows.filter((row) => !accountResults?.[row.accountId]));
}

interface StaggeredPostState {
  scheduledFor: Date | null;
  accountIds: string[];
  accountSchedules?: AccountScheduleRow[] | null;
  accountResults?: AccountResultsMap | null;
}

/**
 * Accounts the dispatcher must publish now: not attempted yet (no
 * `accountResults` entry; successes are never retried and failures are not
 * auto-retried by a later batch) and whose own time has arrived. An account
 * without a row falls back to Post.scheduledFor.
 */
export function dueStaggeredAccountIds(post: StaggeredPostState, now: Date): string[] {
  const rowByAccount = new Map((post.accountSchedules ?? []).map((row) => [row.accountId, row.scheduledFor]));
  return post.accountIds.filter((accountId) => {
    if (post.accountResults?.[accountId]) return false;
    const at = rowByAccount.get(accountId) ?? post.scheduledFor;
    return at !== null && at.getTime() <= now.getTime();
  });
}

/**
 * One row per account: its stored time, or `fallback` (Post.scheduledFor) for
 * an account whose row is missing. Used to compute the next pointer.
 */
export function effectiveScheduleRows(
  accountIds: string[],
  rows: AccountScheduleRow[] | null | undefined,
  fallback: Date,
): AccountScheduleRow[] {
  const rowByAccount = new Map((rows ?? []).map((row) => [row.accountId, row.scheduledFor]));
  return accountIds.map((accountId) => ({ accountId, scheduledFor: rowByAccount.get(accountId) ?? fallback }));
}

/** Accounts with no `accountResults` entry yet, whether or not their time has arrived. */
export function remainingStaggeredAccountIds(
  post: Pick<StaggeredPostState, "accountIds" | "accountResults">,
): string[] {
  return post.accountIds.filter((accountId) => !post.accountResults?.[accountId]);
}

/**
 * Drops the failure entries of `accountIds` so those accounts become due again;
 * successes and failures of other accounts are kept. Returns null when nothing is left.
 */
export function withoutAccountFailures(
  accountResults: AccountResultsMap | null | undefined,
  accountIds: Iterable<string>,
): AccountResultsMap | null {
  const retried = new Set(accountIds);
  const kept = Object.fromEntries(
    Object.entries(accountResults ?? {}).filter(([accountId, result]) => result.success || !retried.has(accountId)),
  );
  return Object.keys(kept).length > 0 ? (kept as AccountResultsMap) : null;
}

/** Keeps successful entries only, so failed accounts become due (retryable) again. Returns null when nothing is left. */
export function withoutFailedAccountResults(
  accountResults: AccountResultsMap | null | undefined,
): AccountResultsMap | null {
  const kept = Object.fromEntries(Object.entries(accountResults ?? {}).filter(([, result]) => result.success));
  return Object.keys(kept).length > 0 ? (kept as AccountResultsMap) : null;
}

export function isStaggered(post: { accountSchedules?: AccountScheduleRow[] | null }): boolean {
  return (post.accountSchedules?.length ?? 0) > 0;
}

export interface PlanAccountSchedulesInput {
  mode: "schedule" | "draft";
  /** The post's final account list. */
  accountIds: string[];
  /** Accounts that already have a publish attempt; their rows are frozen. */
  attemptedAccountIds?: Iterable<string>;
  /** Rows currently stored for the post. */
  existingRows?: AccountScheduleRow[];
  /** Explicit per-account times from the request (accountSchedules or next-slot results). */
  requested?: AccountScheduleRow[];
  /** Explicit plain time from the request; applies to every unattempted account. */
  plainScheduledFor?: Date | null;
  /** Limits `plainScheduledFor` to these accounts (a retry resets only the accounts it retries). */
  plainAccountIds?: Iterable<string>;
  now?: Date;
}

/**
 * Normalizes per-account times into the rows to store and the dispatcher
 * pointer. Rules:
 * - Requested entries must reference the post's accounts, once each.
 * - Accounts without a time get the earliest explicit/existing time.
 * - When scheduling, every unattempted time must be in the future.
 * - Rows collapse to a plain `scheduledFor` when all times are equal and no
 *   account has been attempted yet.
 * - The pointer is the earliest unattempted time (null for drafts).
 */
export function planAccountSchedules(input: PlanAccountSchedulesInput): AccountSchedulePlan {
  const now = input.now ?? new Date();
  const accountSet = new Set(input.accountIds);
  const frozen = new Set([...(input.attemptedAccountIds ?? [])].filter((accountId) => accountSet.has(accountId)));
  const times = new Map<string, Date>();

  for (const row of input.existingRows ?? []) {
    if (accountSet.has(row.accountId)) times.set(row.accountId, row.scheduledFor);
  }

  const requested = input.requested ?? [];
  const seen = new Set<string>();
  for (const row of requested) {
    if (!accountSet.has(row.accountId)) {
      throw new BadRequestError(serverMessage("accountSchedules can only reference the post's accounts."));
    }
    if (seen.has(row.accountId)) {
      throw new BadRequestError(serverMessage("accountSchedules contains an account more than once."));
    }
    seen.add(row.accountId);
    if (!frozen.has(row.accountId)) times.set(row.accountId, row.scheduledFor);
  }

  if (!input.requested && input.plainScheduledFor) {
    const plainScope = input.plainAccountIds ? new Set(input.plainAccountIds) : undefined;
    for (const accountId of input.accountIds) {
      if (!frozen.has(accountId) && (!plainScope || plainScope.has(accountId)))
        times.set(accountId, input.plainScheduledFor);
    }
  }

  const known = [...times].map(([accountId, scheduledFor]) => ({ accountId, scheduledFor }));
  const fallback = earliest(known.filter((row) => !frozen.has(row.accountId))) ?? earliest(known);
  if (!fallback) return { scheduledFor: null, rows: [] };
  const rows = input.accountIds.map((accountId) => ({ accountId, scheduledFor: times.get(accountId) ?? fallback }));

  const open = rows.filter((row) => !frozen.has(row.accountId));
  if (input.mode === "schedule" && open.some((row) => row.scheduledFor.getTime() <= now.getTime())) {
    throw new BadRequestError(serverMessage(SCHEDULED_TIME_PAST_MESSAGE), "INVALID_SCHEDULED_TIME");
  }

  const distinct = new Set(rows.map((row) => row.scheduledFor.getTime())).size;
  const collapsed = frozen.size === 0 && distinct <= 1;
  const pointer = earliest(open) ?? earliest(rows);
  return {
    scheduledFor: input.mode === "draft" ? null : pointer,
    rows: collapsed ? [] : rows,
  };
}

/**
 * Splits a post's accounts into publish-time groups, for checks that depend
 * on the publish time (credential validity). A non-staggered post is one group.
 */
export function groupAccountsByPublishTime(
  accountIds: string[],
  rows: AccountScheduleRow[],
  fallback: Date,
): Array<{ accountIds: string[]; publishAt: Date }> {
  const groups = new Map<number, { accountIds: string[]; publishAt: Date }>();
  const rowByAccount = new Map(rows.map((row) => [row.accountId, row.scheduledFor]));
  for (const accountId of accountIds) {
    const publishAt = rowByAccount.get(accountId) ?? fallback;
    const group = groups.get(publishAt.getTime()) ?? { accountIds: [], publishAt };
    group.accountIds.push(accountId);
    groups.set(publishAt.getTime(), group);
  }
  return [...groups.values()];
}

/** Latest publish time of a post, used for trial-expiry style warnings. */
export function latestPublishTime(rows: AccountScheduleRow[], fallback: Date | null): Date | null {
  return rows.reduce<Date | null>(
    (max, row) => (max === null || row.scheduledFor.getTime() > max.getTime() ? row.scheduledFor : max),
    fallback,
  );
}
