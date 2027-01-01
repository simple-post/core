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
/** Shuffle picks among free slots inside this window, starting at the soonest. */
export const SHUFFLE_WINDOW_DAYS = 14;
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
  /** Team reviews have one approved time across all destinations. */
  sharedTime?: boolean;
  /** IANA zone; defaults to the user's publishing preference, then UTC. */
  timeZone?: string | null;
  now?: Date;
  after?: Date;
  /** A post being edited: its own occupancy must not block its own slot. */
  excludePostId?: string | null;
  /** When set, overrides the category's shuffle flag. */
  shuffle?: boolean;
  /** Source of randomness for shuffle. Defaults to Math.random. */
  random?: () => number;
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
 * For assistants. Slots are wall-clock times in the user's own timezone, so a
 * saved timezone wins over the one a model guessed from the conversation.
 */
export async function resolveAssistantSlotTimeZone(userId: string, suggested?: string | null): Promise<string> {
  const { timeZone, timeZoneConfirmed } = await readPublishingPreferences(userId);
  return resolveSchedulingTimeZone(userId, timeZoneConfirmed ? timeZone : suggested);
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
export async function loadOccupiedMinutes(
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

function accountLabel(account: { platform: string; username: string | null; displayName: string | null }): string {
  const platform = getPlatformName(normalizePlatformId(account.platform));
  const name = account.displayName || account.username;
  return name ? `${platform} (${name})` : platform;
}

/** Soonest free slot, or a random one inside the shuffle window. */
export function pickSlotOccurrence(
  occurrences: Date[],
  shuffle: boolean,
  random: () => number = Math.random,
): Date | undefined {
  if (occurrences.length === 0) return undefined;
  if (!shuffle) return occurrences[0];
  const limit = occurrences[0].getTime() + SHUFFLE_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  const window = occurrences.filter((instant) => instant.getTime() <= limit);
  const pool = window.length > 0 ? window : [occurrences[0]];
  const index = Math.min(pool.length - 1, Math.max(0, Math.floor(random() * pool.length)));
  return pool[index];
}

/**
 * The next free posting slot for each account, using that account's effective
 * slots (category+account, category, account, then general) and skipping
 * minutes that account already has a scheduled post. Accounts do not share a
 * time just because they are on the same platform. A category with shuffle
 * picks at random among the free slots in the next 14 days. Throws a
 * ValidationError naming the account when it has no free slot within 60 days.
 */
export async function computeNextSlotTimes(input: ComputeNextSlotInput): Promise<NextSlotResult[]> {
  // expandSlotOccurrences reserves one minute for dispatch. A quote only
  // needs to be strictly later than its source, even outside today's horizon.
  const now = new Date(Math.max((input.now ?? new Date()).getTime(), (input.after?.getTime() ?? 0) - 60_000));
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
  let shuffle = input.shuffle ?? false;
  if (input.shuffle === undefined && categoryId) {
    const category = await prisma.postCategory.findUnique({
      where: { id: categoryId },
      select: { shuffle: true },
    });
    shuffle = category?.shuffle ?? false;
  }

  const accounts = await prisma.connectedAccount.findMany({
    where: { id: { in: accountIds }, ...accountScopeWhere(workspace) },
    select: { id: true, platform: true, username: true, displayName: true },
  });
  if (accounts.length !== accountIds.length)
    throw new NotFoundError(serverMessage("One or more accounts were not found"));
  const byId = new Map(accounts.map((account) => [account.id, account]));

  const [scopes, occupied] = await Promise.all([
    loadWorkspaceSlotScopes(workspace),
    loadOccupiedMinutes(workspace, timeZone, now, input.excludePostId),
  ]);

  const candidates = accountIds.map((accountId) => {
    const account = byId.get(accountId)!;
    const platform = normalizePlatformId(account.platform);
    const effective = resolveEffectiveSlots(scopes, categoryId, accountId);
    const occurrences = effective ? expandSlotOccurrences(effective.slots, timeZone, now) : [];
    const free = occurrences.filter(
      (instant) =>
        (!input.after || instant > input.after) && !occupied.get(accountId)?.has(localMinuteKey(instant, timeZone)),
    );
    if (!effective || free.length === 0) {
      throw new ValidationError(
        { accountId, reason: "NO_FREE_POSTING_SLOT" },
        serverMessage(
          "No free posting slot for {{account}} in the next {{days}} days. Add posting slots in Settings.",
          {
            account: accountLabel(account),
            days: String(NEXT_SLOT_HORIZON_DAYS),
          },
        ),
      );
    }
    return { accountId, platform, free, source: effective.source };
  });

  if (input.sharedTime) {
    let common = candidates[0].free;
    for (const candidate of candidates.slice(1)) {
      const available = new Set(candidate.free.map((time) => time.getTime()));
      common = common.filter((time) => available.has(time.getTime()));
    }
    const scheduledFor = pickSlotOccurrence(common, shuffle, input.random);
    // Individual accounts have slots, but no shared one. Keep custom scheduling available.
    if (!scheduledFor) return [];
    return candidates.map(({ accountId, platform, source }) => ({ accountId, platform, source, scheduledFor }));
  }
  return candidates.map(({ accountId, platform, source, free }) => ({
    accountId,
    platform,
    source,
    scheduledFor: pickSlotOccurrence(free, shuffle, input.random)!,
  }));
}

/** True when every result has the same instant (the post is not staggered). */
export function hasSingleNextSlotTime(results: Array<{ scheduledFor: Date }>): boolean {
  return new Set(results.map((result) => result.scheduledFor.getTime())).size <= 1;
}
