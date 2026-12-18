import { getPlatformName, normalizePlatformId } from "@/components/visual/platforms";
import { assertCategoryMatchesWorkspace } from "@/lib/categories/service";
import { serverMessage } from "@/lib/i18n/server";
import { parseSlotTime, type PostingSlotConfig } from "@/lib/posting-slots/occurrences";
import { loadWorkspaceSlotScopes, resolveEffectiveSlots, type EffectiveSlotSource } from "@/lib/posting-slots/settings";
import {
  addCalendarDays,
  calendarDateForInstant,
  calendarDateToUtc,
  enumerateDays,
  localMinuteKey,
  formatCalendarDate,
  zonedDateTimeToInstant,
  validateTimeZone,
} from "@/lib/posting-slots/timezone";
import { readPublishingPreferences } from "@/lib/preferences/publishing";
import { prisma } from "@/lib/prisma";
import { resolveSchedulingWorkspace, type SchedulingWorkspace } from "@/lib/scheduling/workspace-scope";
import { BadRequestError, NotFoundError, ValidationError } from "@/lib/utils/errors";

/** How far ahead an occurrence may be found. */
export const NEXT_SLOT_HORIZON_DAYS = 60;
export const NEXT_SLOT_MAX_ACCOUNTS = 50;

export type NextSlotSource = EffectiveSlotSource;

export interface NextSlotResult {
  accountId: string;
  platform: string;
  scheduledFor: Date;
  source: NextSlotSource;
}

export interface ComputeNextSlotInput {
  /** The acting user. Must be able to read the workspace (Personal: always). */
  userId: string;
  workspaceId?: string | null;
  categoryId?: string | null;
  accountIds: string[];
  /** IANA zone; defaults to the user's publishing preference, then UTC. */
  timeZone?: string | null;
  now?: Date;
  /** A post being edited: its own occupancy must not block its own slot. */
  excludePostId?: string | null;
}

export async function resolveSchedulingTimeZone(userId: string, explicit?: string | null): Promise<string> {
  const preferences = explicit ? null : await readPublishingPreferences(userId);
  const timeZone = explicit || preferences?.timeZone || "UTC";
  try {
    validateTimeZone(timeZone);
  } catch {
    throw new BadRequestError(serverMessage("Choose a valid IANA timezone, such as Europe/Berlin."));
  }
  return timeZone;
}

/**
 * All slot occurrences (instants) of `slots` in `timeZone` strictly after
 * `now + 1 minute` and within the horizon, ascending. DST-safe: wall-clock
 * times that do not exist (spring-forward gap) are skipped, ambiguous ones
 * (fall-back) resolve to a single instant.
 */
export function expandSlotOccurrences(
  slots: PostingSlotConfig[],
  timeZone: string,
  now: Date,
  horizonDays = NEXT_SLOT_HORIZON_DAYS,
): Date[] {
  const earliest = now.getTime() + 60_000;
  const today = calendarDateForInstant(now, timeZone);
  const occurrences = new Map<number, Date>();

  for (const date of enumerateDays(today, addCalendarDays(today, horizonDays + 1))) {
    const weekday = calendarDateToUtc(date).getUTCDay();
    for (const slot of slots) {
      if (!slot.weekdays.includes(weekday) || !parseSlotTime(slot.time)) continue;
      const instant = zonedDateTimeToInstant(date, slot.time, timeZone);
      if (localMinuteKey(instant, timeZone) !== `${formatCalendarDate(date)}T${slot.time}`) continue;
      if (instant.getTime() > earliest) occurrences.set(instant.getTime(), instant);
    }
  }

  return [...occurrences.values()].sort((a, b) => a.getTime() - b.getTime());
}

/** Local minutes already taken per account by scheduled/pending posts of the workspace. */
async function loadOccupiedMinutes(
  workspace: SchedulingWorkspace,
  timeZone: string,
  now: Date,
  excludePostId: string | null | undefined,
): Promise<Map<string, Set<string>>> {
  const horizonEnd = new Date(now.getTime() + (NEXT_SLOT_HORIZON_DAYS + 2) * 24 * 60 * 60 * 1000);
  const range = { gte: now, lt: horizonEnd };
  const posts = await prisma.post.findMany({
    where: {
      ...(workspace.workspaceId
        ? { accounts: { some: { workspaceId: workspace.workspaceId } } }
        : { userId: workspace.ownerId, accounts: { some: { workspaceId: null } } }),
      status: { in: ["scheduled", "pending"] },
      ...(excludePostId ? { id: { not: excludePostId } } : {}),
      OR: [{ scheduledFor: range }, { accountSchedules: { some: { scheduledFor: range } } }],
    },
    select: {
      scheduledFor: true,
      accounts: { select: { id: true } },
      accountSchedules: { select: { accountId: true, scheduledFor: true } },
    },
  });

  const occupied = new Map<string, Set<string>>();
  for (const post of posts) {
    const rowByAccount = new Map(post.accountSchedules.map((row) => [row.accountId, row.scheduledFor]));
    for (const account of post.accounts) {
      const at = rowByAccount.get(account.id) ?? post.scheduledFor;
      if (!at) continue;
      const minutes = occupied.get(account.id) ?? new Set<string>();
      minutes.add(localMinuteKey(at, timeZone));
      occupied.set(account.id, minutes);
    }
  }
  return occupied;
}

function accountScopeWhere(workspace: SchedulingWorkspace) {
  return workspace.workspaceId
    ? { workspaceId: workspace.workspaceId }
    : { userId: workspace.ownerId, workspaceId: null };
}

/**
 * The next free posting slot per platform for the given accounts, using the
 * effective (category/platform/general) slots of the workspace and skipping
 * minutes another scheduled post already uses on one of the selected accounts
 * of that platform. Accounts of one platform always share one time. Throws a ValidationError naming the
 * platform when it has no free slot within 60 days.
 */
export async function computeNextSlotTimes(input: ComputeNextSlotInput): Promise<NextSlotResult[]> {
  const now = input.now ?? new Date();
  const accountIds = [...new Set(input.accountIds)];
  if (accountIds.length === 0) throw new BadRequestError(serverMessage("Choose at least one account."));
  if (accountIds.length > NEXT_SLOT_MAX_ACCOUNTS) {
    throw new BadRequestError(
      serverMessage("Choose at most {{max}} accounts.", { max: String(NEXT_SLOT_MAX_ACCOUNTS) }),
    );
  }

  const workspace = await resolveSchedulingWorkspace(input.userId, input.workspaceId, "read");
  const timeZone = await resolveSchedulingTimeZone(input.userId, input.timeZone);
  const categoryId = input.categoryId ?? null;
  if (categoryId) await assertCategoryMatchesWorkspace(input.userId, categoryId, workspace.workspaceId);

  const accounts = await prisma.connectedAccount.findMany({
    where: { id: { in: accountIds }, ...accountScopeWhere(workspace) },
    select: { id: true, platform: true },
  });
  if (accounts.length !== accountIds.length)
    throw new NotFoundError(serverMessage("One or more accounts were not found"));
  const platformByAccount = new Map(accounts.map((account) => [account.id, normalizePlatformId(account.platform)]));
  const platforms = [...new Set(platformByAccount.values())];

  const [scopes, occupied] = await Promise.all([
    loadWorkspaceSlotScopes(workspace),
    loadOccupiedMinutes(workspace, timeZone, now, input.excludePostId),
  ]);

  const byPlatform = new Map<string, { scheduledFor: Date; source: NextSlotSource }>();
  for (const platform of platforms) {
    const effective = resolveEffectiveSlots(scopes, categoryId, platform);
    const platformAccountIds = accountIds.filter((accountId) => platformByAccount.get(accountId) === platform);
    const scheduledFor = effective
      ? expandSlotOccurrences(effective.slots, timeZone, now).find((instant) => {
          const minute = localMinuteKey(instant, timeZone);
          return platformAccountIds.every((accountId) => !occupied.get(accountId)?.has(minute));
        })
      : undefined;
    if (!effective || !scheduledFor) {
      throw new ValidationError(
        { platform },
        serverMessage(
          "No free posting slot for {{platform}} in the next {{days}} days. Add posting slots in Settings.",
          {
            platform: getPlatformName(platform),
            days: String(NEXT_SLOT_HORIZON_DAYS),
          },
        ),
      );
    }
    byPlatform.set(platform, { scheduledFor, source: effective.source });
  }

  return accountIds.map((accountId) => {
    const platform = platformByAccount.get(accountId)!;
    return { accountId, platform, ...byPlatform.get(platform)! };
  });
}

/** True when every result has the same instant (the post is not staggered). */
export function hasSingleNextSlotTime(results: Array<{ scheduledFor: Date }>): boolean {
  return new Set(results.map((result) => result.scheduledFor.getTime())).size <= 1;
}
