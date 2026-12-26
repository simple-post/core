import { z } from "zod";

import { PostsModel } from "@/lib/db";
import { getAppBaseUrl, hasMcpScope } from "@/lib/mcp/config";
import { getConnectAccountsUrl, hasConnectedAccounts } from "@/lib/mcp/connect-guidance";
import type { McpToolAuthContext } from "@/lib/mcp/server";
import { mcpWorkspaceId } from "@/lib/mcp/workspace-scope";
import { localDateTime } from "@/lib/posting/local-date-time";
import {
  loadOccupiedMinutes,
  NEXT_SLOT_HORIZON_DAYS,
  resolveAssistantSlotTimeZone,
} from "@/lib/posting-slots/next-slot";
import {
  getUserPostingSlots,
  loadWorkspaceSlotScopes,
  resolveEffectiveSlots,
  type PostingSlot,
  type PostingSlotScopeSlots,
} from "@/lib/posting-slots/settings";
import {
  addCalendarDays,
  calendarDateForInstant,
  calendarDateToUtc,
  enumerateDays,
  formatCalendarDate,
  localMinuteKey,
  parseCalendarDate,
  validateTimeZone,
  zonedDateTimeToInstant,
  type CalendarDate,
} from "@/lib/posting-slots/timezone";
import { prisma } from "@/lib/prisma";
import { requireBigBangScheduling } from "@/lib/scheduling/access";
import { resolveSchedulingWorkspace } from "@/lib/scheduling/workspace-scope";
import { listThreadsScheduleMarkers } from "@/lib/threads-schedule-markers";
import { youtubePostIds } from "@/lib/youtube/api-access";
import type { AccountResultsMap } from "@/types";

import { loadTeamCalendar, scheduleWorkspaceChoices } from "./schedule-workspaces";

export const scheduleViewSchema = z.enum(["day", "week", "month"]);
export type ScheduleView = z.infer<typeof scheduleViewSchema>;

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export const showScheduleSchema = z.object({
  workspaceId: mcpWorkspaceId,
  view: scheduleViewSchema
    .default("week")
    .describe("Calendar period to retrieve. Use day, week, or month based on the user's request."),
  date: z
    .string()
    .regex(ISO_DATE_PATTERN, "date must use YYYY-MM-DD")
    .optional()
    .describe("Date inside the requested period, in the user's timezone. Defaults to today."),
  timeZone: z
    .string()
    .optional()
    .describe(
      "IANA timezone used to display the calendar, such as Europe/Berlin. Defaults to the user's saved publishing timezone. Recurring posting slots always follow the saved timezone.",
    ),
  categoryId: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe(
      'Only show Personal posts in this category (ID from list_post_categories), or "none" for posts without a category. Open slots then show that category\'s effective slots. Team workflow posts have no categories.',
    ),
});

const scheduleEntrySchema = z.object({
  id: z.string(),
  kind: z.enum(["slot", "post", "external"]),
  threadsSchedule: z.object({ handle: z.string(), url: z.string() }).optional(),
  at: z.string(),
  localTime: z.string(),
  isPast: z.boolean(),
  postId: z.string().nullable(),
  message: z.string().nullable(),
  status: z.enum(["open", "scheduled", "pending", "published", "failed", "past_due", "draft", "canceled", "external"]),
  platforms: z.array(z.string()),
  errorMessage: z.string().nullable(),
  workflowState: z.string().optional(),
  webUrl: z
    .string()
    .optional()
    .describe(
      "Present only for a post that includes YouTube. Other tools reject its postId: give the user this link to open or change it in the signed-in web app.",
    ),
  category: z.object({ name: z.string(), color: z.string(), paused: z.boolean().optional() }).optional(),
});

const scheduleDaySchema = z.object({
  date: z.string(),
  weekday: z.string(),
  weekdayShort: z.string(),
  dayNumber: z.number(),
  inPeriod: z.boolean(),
  isToday: z.boolean(),
  entries: z.array(scheduleEntrySchema),
});

const workspaceChoiceSchema = z.object({ id: z.string().nullable(), name: z.string(), color: z.string() });

export const showScheduleOutputSchema = z.object({
  workspace: workspaceChoiceSchema.optional(),
  workspaceChoices: z.array(workspaceChoiceSchema).optional(),
  canReadAccounts: z.boolean().optional().describe("Whether the connection can list Personal Workspace destinations."),
  workspacePermissions: z
    .object({
      canReadAccounts: z.boolean(),
      canEdit: z.boolean(),
      canApprove: z.boolean(),
      canSchedule: z.boolean(),
    })
    .optional()
    .describe("Team workflow permissions, returned only for a team calendar."),
  kind: z.literal("schedule"),
  hasPostingSlots: z.boolean().optional(),
  view: scheduleViewSchema,
  anchorDate: z.string(),
  previousAnchorDate: z.string(),
  nextAnchorDate: z.string(),
  todayAnchorDate: z.string(),
  timeZone: z.string(),
  periodLabel: z.string(),
  rangeStart: z.string(),
  rangeEnd: z.string(),
  days: z.array(scheduleDaySchema),
  summary: z.object({
    openSlotCount: z.number(),
    plannedCount: z.number().optional(),
    canceledCount: z.number().optional(),
    scheduledCount: z.number(),
    publishedCount: z.number(),
    failedCount: z.number(),
    pastCount: z.number(),
  }),
  connectAccountsUrl: z
    .string()
    .optional()
    .describe(
      "Present only when no account is connected, even if earlier posts remain on the calendar: the SimplePost page where the user connects one.",
    ),
});

function addCalendarMonths(date: CalendarDate, months: number): CalendarDate {
  const next = new Date(Date.UTC(date.year, date.month - 1 + months, 1));
  return { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: 1 };
}

function startOfCalendarMonth(date: CalendarDate): CalendarDate {
  return { year: date.year, month: date.month, day: 1 };
}

function startOfCalendarWeek(date: CalendarDate): CalendarDate {
  const day = calendarDateToUtc(date).getUTCDay();
  return addCalendarDays(date, -((day + 6) % 7));
}

function formatCalendarLabel(date: CalendarDate, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" }).format(calendarDateToUtc(date));
}

function getPeriod(view: ScheduleView, anchor: CalendarDate) {
  if (view === "month") {
    const periodStart = startOfCalendarMonth(anchor);
    const periodEnd = addCalendarMonths(periodStart, 1);
    const fetchStart = startOfCalendarWeek(periodStart);
    const fetchEnd = startOfCalendarWeek(addCalendarDays(periodEnd, 6));
    return { periodStart, periodEnd, fetchStart, fetchEnd };
  }

  const periodStart = view === "week" ? startOfCalendarWeek(anchor) : anchor;
  const periodEnd = addCalendarDays(periodStart, view === "week" ? 7 : 1);
  return { periodStart, periodEnd, fetchStart: periodStart, fetchEnd: periodEnd };
}

function getPeriodLabel(view: ScheduleView, start: CalendarDate, end: CalendarDate): string {
  if (view === "month") {
    return formatCalendarLabel(start, { month: "long", year: "numeric" });
  }
  if (view === "day") {
    return formatCalendarLabel(start, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  }

  const lastDay = addCalendarDays(end, -1);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).formatRange(calendarDateToUtc(start), calendarDateToUtc(lastDay));
}

function getNavigationAnchor(view: ScheduleView, anchor: CalendarDate, direction: -1 | 1): CalendarDate {
  if (view === "month") return addCalendarMonths(anchor, direction);
  return addCalendarDays(anchor, direction * (view === "week" ? 7 : 1));
}

function localTimeLabel(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
  }).format(instant);
}

function postStatus(post: { status: string; scheduledFor: Date | null }, now: Date) {
  if (post.status === "canceled") return "canceled" as const;
  if (post.status === "draft") return "draft" as const;
  if (post.status === "failed") return "failed" as const;
  if (post.status === "published") return "published" as const;
  if (post.status === "pending") return "pending" as const;
  if (post.scheduledFor && post.scheduledFor <= now) return "past_due" as const;
  return "scheduled" as const;
}

function withPlatforms<T extends { accountIds: string[] }>(post: T, platformByAccount: ReadonlyMap<string, string>) {
  return {
    ...post,
    platforms: [...new Set(post.accountIds.flatMap((id) => platformByAccount.get(id) ?? []))],
    workflowState: undefined,
  };
}

async function loadPersonalCalendar(
  userId: string,
  rangeStart: Date,
  rangeEnd: Date,
  options: { bigBang: boolean; category?: string },
) {
  // Posts with YouTube are shown with what the user wrote and planned in SimplePost, nothing read from YouTube.
  const repository = new PostsModel(userId);
  const [slots, scopes, posts, allPosts, connected, markers] = await Promise.all([
    options.bigBang ? [] : getUserPostingSlots(userId),
    options.bigBang ? loadWorkspaceSlotScopes({ workspaceId: null, ownerId: userId }, true) : undefined,
    options.category
      ? repository.getPostsBetween(rangeStart, rangeEnd, { category: options.category })
      : repository.getPostsBetween(rangeStart, rangeEnd),
    // Slot occupancy ignores categories: a post in another category still takes the slot.
    options.category ? repository.getPostsBetween(rangeStart, rangeEnd) : undefined,
    hasConnectedAccounts(userId),
    listThreadsScheduleMarkers(userId, rangeStart, rangeEnd),
  ]);

  const accountIds = [...new Set([...posts, ...(allPosts ?? [])].flatMap((post) => post.accountIds))];
  const [accounts, youtubeIds] = await Promise.all([
    accountIds.length === 0
      ? []
      : prisma.connectedAccount.findMany({
          where: { userId, workspaceId: null, id: { in: accountIds } },
          select: { id: true, platform: true },
        }),
    youtubePostIds(
      userId,
      posts.map((post) => post.id),
    ),
  ]);
  const platformByAccount = new Map(accounts.map((account) => [account.id, account.platform]));
  return {
    slots,
    scopes,
    connected,
    markers,
    platformByAccount,
    posts: posts.map((post) => ({
      ...withPlatforms(post, platformByAccount),
      ...(youtubeIds.has(post.id) && { webUrl: `${getAppBaseUrl()}/posts/${encodeURIComponent(post.id)}` }),
    })),
    // Every post in range, whatever its category; only used for slot occupancy.
    occupancyPosts: allPosts?.map((post) => withPlatforms(post, platformByAccount)),
  };
}

interface CalendarPost {
  id: string;
  message: string | null;
  scheduledFor: Date | null;
  publishedAt?: Date | null;
  status: string;
  accountIds?: string[];
  platforms: string[];
  errorMessage?: string | null;
  workflowState?: string;
  webUrl?: string;
  category?: { name: string; color: string; paused?: boolean } | null;
  accountSchedules?: Array<{ accountId: string; scheduledFor: Date }>;
  accountResults?: AccountResultsMap | null;
  errorDetails?: { retryAccountIds?: unknown } | null;
}

/** One calendar entry of a post: a staggered post has one per distinct time. */
interface PostOccurrence {
  entryId: string;
  post: CalendarPost;
  at: Date;
  accountIds: string[];
  platforms: string[];
  status: z.infer<typeof scheduleEntrySchema>["status"];
  errorMessage: string | null;
}

/** A published post sits at the moment it went out, as in the web calendar. */
function singleTime(post: CalendarPost): Date | null {
  return (post.status === "published" && post.publishedAt) || post.scheduledFor;
}

/** Accounts waiting for an automatic retry; these are not terminal failures. */
function retryingAccountIds(post: CalendarPost): Set<string> {
  return new Set(
    Array.isArray(post.errorDetails?.retryAccountIds) ? (post.errorDetails.retryAccountIds as string[]) : [],
  );
}

function groupStatus(post: CalendarPost, accountIds: string[], at: Date, now: Date) {
  if (post.status === "canceled") return "canceled" as const;
  if (post.status === "draft") return "draft" as const;
  const retrying = retryingAccountIds(post);
  const results = accountIds.map((accountId) => post.accountResults?.[accountId]);
  if (results.some((result, index) => result && !result.success && !retrying.has(accountIds[index])))
    return "failed" as const;
  if (results.every((result) => result?.success)) return "published" as const;
  if (post.status === "pending") return "pending" as const;
  // Deferred retries and accounts not attempted yet are still scheduled.
  if (results.some((result, index) => result && retrying.has(accountIds[index]))) return "scheduled" as const;
  return at <= now ? ("past_due" as const) : ("scheduled" as const);
}

/**
 * Splits staggered posts (per-account times) into one occurrence per distinct
 * time, each with only that time's platforms and the same post id. Other posts
 * yield a single occurrence.
 */
function postOccurrences(
  posts: CalendarPost[],
  platformByAccount: ReadonlyMap<string, string>,
  now: Date,
): PostOccurrence[] {
  return posts.flatMap((post): PostOccurrence[] => {
    if (post.accountSchedules?.length) {
      const groups = new Map<number, { at: Date; accountIds: string[] }>();
      for (const row of post.accountSchedules) {
        const group = groups.get(row.scheduledFor.getTime()) ?? { at: row.scheduledFor, accountIds: [] };
        group.accountIds.push(row.accountId);
        groups.set(row.scheduledFor.getTime(), group);
      }
      return [...groups.values()]
        .sort((a, b) => a.at.getTime() - b.at.getTime())
        .map((group) => {
          const retrying = retryingAccountIds(post);
          const failed = group.accountIds
            .filter((accountId) => !retrying.has(accountId))
            .map((accountId) => post.accountResults?.[accountId])
            .find((result) => result && !result.success);
          const status = groupStatus(post, group.accountIds, group.at, now);
          return {
            entryId: `post:${post.id}@${group.at.toISOString()}`,
            post,
            at: group.at,
            accountIds: group.accountIds,
            platforms: [...new Set(group.accountIds.flatMap((id) => platformByAccount.get(id) ?? []))],
            status,
            errorMessage: status === "failed" ? (failed?.message ?? failed?.error ?? post.errorMessage ?? null) : null,
          };
        });
    }
    const at = singleTime(post);
    if (!at) return [];
    return [
      {
        entryId: `post:${post.id}`,
        post,
        at,
        accountIds: post.accountIds ?? [],
        platforms: post.platforms,
        status: postStatus(post, now),
        errorMessage: post.errorMessage ?? null,
      },
    ];
  });
}

interface SlotSource {
  /** Account the slots belong to; null = general (every account not overridden). */
  accountId: string | null;
  /** Platform of that account, used as the slot badge. Null for general slots. */
  platform: string | null;
  slots: PostingSlot[];
}

/**
 * Slot rows the calendar shows: the effective general slots (with a category
 * filter, that category's slots) plus one labelled source per account whose
 * effective slots come from an account-specific scope.
 */
function scopedSlotSources(
  scopes: PostingSlotScopeSlots[],
  categoryFilter: string | undefined,
  platformByAccount: ReadonlyMap<string, string>,
): SlotSource[] {
  const categoryId = categoryFilter && categoryFilter !== "none" ? categoryFilter : null;
  const generic = resolveEffectiveSlots(scopes, categoryId, null);
  const sources: SlotSource[] = generic ? [{ accountId: null, platform: null, slots: generic.slots }] : [];
  const accountIds = new Set(
    scopes.flatMap((scope) =>
      scope.accountId && (scope.categoryId === null || scope.categoryId === categoryId) ? [scope.accountId] : [],
    ),
  );
  for (const accountId of [...accountIds].sort()) {
    const effective = resolveEffectiveSlots(scopes, categoryId, accountId);
    if (effective && (effective.source === "account" || effective.source === "category_account")) {
      sources.push({
        accountId,
        platform: platformByAccount.get(accountId) ?? null,
        slots: effective.slots,
      });
    }
  }
  return sources;
}

export async function getEditorScheduleSlots(userId: string, timeZone: string, excludePostId?: string) {
  const now = new Date();
  const today = calendarDateForInstant(now, timeZone);
  const finalDay = addCalendarDays(today, NEXT_SLOT_HORIZON_DAYS);
  const slots = await getUserPostingSlots(userId);
  const nextSlots = new Map<string, Date>();

  for (const date of enumerateDays(today, finalDay)) {
    const weekday = calendarDateToUtc(date).getUTCDay();
    for (const slot of slots) {
      if (!slot.weekdays.includes(weekday)) continue;
      const instant = zonedDateTimeToInstant(date, slot.time, timeZone);
      const key = `${formatCalendarDate(date)}T${slot.time}`;
      if (instant > now && localDateTime(instant, timeZone) === key) nextSlots.set(key, instant);
    }
    if (nextSlots.size >= 14) break;
  }

  const upcoming = [...nextSlots].slice(0, 14);
  // The editor offers one time for all accounts. Reserve a minute if any
  // destination would conflict, using the same rules as next-slot scheduling.
  const occupied =
    upcoming.length > 0
      ? await loadOccupiedMinutes({ ownerId: userId, workspaceId: null }, timeZone, now, excludePostId)
      : new Map<string, Set<string>>();
  const bookings = [...occupied.values()];
  return {
    hasConfiguredSlots: slots.length > 0,
    slots: upcoming.map(([key, instant]) => ({
      date: instant.toISOString(),
      booked: bookings.some((minutes) => minutes.has(key)),
    })),
  };
}

export async function getSchedule(
  userId: string,
  input: z.infer<typeof showScheduleSchema>,
  access: Omit<McpToolAuthContext, "userId"> = {},
): Promise<z.infer<typeof showScheduleOutputSchema>> {
  const context = { ...access, userId };
  // A missing timezone used to pass Intl (it means "runtime default") and then
  // fail output validation. Always return a real IANA zone.
  const slotTimeZone = await resolveAssistantSlotTimeZone(userId, input.timeZone);
  const timeZone = input.timeZone || slotTimeZone;
  validateTimeZone(timeZone);
  // Advanced scheduling (BIGBANG): scoped slots, categories and per-platform
  // times. Everyone else gets exactly the schedule they always had.
  if (input.categoryId && !access.bigBangEnabled) await requireBigBangScheduling(userId);
  const bigBang = Boolean(access.bigBangEnabled || input.categoryId);
  const categoryFilter = bigBang ? input.categoryId : undefined;
  const now = new Date();
  const today = calendarDateForInstant(now, timeZone);
  const anchor = input.date ? parseCalendarDate(input.date) : today;
  const period = getPeriod(input.view, anchor);
  const rangeStart = zonedDateTimeToInstant(period.fetchStart, "00:00", timeZone);
  const rangeEnd = zonedDateTimeToInstant(period.fetchEnd, "00:00", timeZone);
  const [choices, team] = await Promise.all([
    scheduleWorkspaceChoices(context),
    input.workspaceId ? loadTeamCalendar(context, input.workspaceId, rangeStart, rangeEnd) : undefined,
  ]);
  const personal = team
    ? undefined
    : await loadPersonalCalendar(userId, rangeStart, rangeEnd, { bigBang, category: categoryFilter });
  const { posts, connected, markers } = team
    ? { posts: team.posts as CalendarPost[], connected: true, markers: team.markers }
    : { posts: personal!.posts as CalendarPost[], connected: personal!.connected, markers: personal!.markers };
  // A team workspace shows its own slots when advanced scheduling is on.
  const scopes = personal
    ? personal.scopes
    : bigBang && input.workspaceId
      ? await loadWorkspaceSlotScopes(await resolveSchedulingWorkspace(userId, input.workspaceId, "read"), true)
      : undefined;
  const platformByAccount = new Map(personal?.platformByAccount ?? []);
  if (scopes?.some((scope) => scope.accountId && !platformByAccount.has(scope.accountId))) {
    const slotAccounts = await prisma.connectedAccount.findMany({
      where: input.workspaceId ? { workspaceId: input.workspaceId } : { userId, workspaceId: null },
      select: { id: true, platform: true },
    });
    for (const account of slotAccounts) platformByAccount.set(account.id, account.platform);
  }
  const slotSources: SlotSource[] = scopes
    ? scopedSlotSources(scopes, categoryFilter, platformByAccount)
    : personal
      ? [{ accountId: null, platform: null, slots: personal.slots }]
      : [];
  const hasPostingSlots = scopes ? scopes.length > 0 : slotSources.some((source) => source.slots.length > 0);

  const occurrences = bigBang
    ? postOccurrences(posts, personal?.platformByAccount ?? new Map(), now)
    : posts.flatMap((post) => {
        const at = singleTime(post);
        return at
          ? [
              {
                entryId: `post:${post.id}`,
                post,
                at,
                accountIds: post.accountIds ?? [],
                platforms: post.platforms,
                status: postStatus(post, now),
                errorMessage: post.errorMessage ?? null,
              },
            ]
          : [];
      });
  // Occupancy: any post at a minute hides the general slot there; an account
  // slot is hidden only by a post on that account.
  const occupiedMinutes = new Set<string>();
  const occupiedByAccount = new Map<string, Set<string>>();
  const occupy = (at: Date, accountIds: string[]) => {
    const key = localMinuteKey(at, timeZone);
    occupiedMinutes.add(key);
    for (const accountId of accountIds) {
      const set = occupiedByAccount.get(accountId) ?? new Set<string>();
      set.add(key);
      occupiedByAccount.set(accountId, set);
    }
  };
  const occupancyOccurrences = personal?.occupancyPosts
    ? postOccurrences(personal.occupancyPosts as CalendarPost[], personal.platformByAccount, now)
    : occurrences;
  for (const occurrence of occupancyOccurrences) occupy(occurrence.at, occurrence.accountIds);

  const summary = {
    openSlotCount: 0,
    scheduledCount: 0,
    publishedCount: 0,
    failedCount: 0,
    pastCount: 0,
  };
  for (const marker of markers) occupy(marker.scheduledFor, []);
  let plannedCount = 0;
  let canceledCount = 0;
  const periodStartKey = formatCalendarDate(period.periodStart);
  const periodEndKey = formatCalendarDate(period.periodEnd);

  // Slots are wall-clock times in the user's own timezone. Place each one on the
  // day it falls on in the displayed timezone.
  const slotOccurrences = new Map<string, { source: SlotSource; instant: Date; key: string }[]>();
  for (const source of slotSources)
    for (const date of enumerateDays(addCalendarDays(period.fetchStart, -1), addCalendarDays(period.fetchEnd, 1))) {
      const weekday = calendarDateToUtc(date).getUTCDay();
      for (const slot of source.slots) {
        if (!slot.weekdays.includes(weekday)) continue;
        const instant = zonedDateTimeToInstant(date, slot.time, slotTimeZone);
        if (localDateTime(instant, slotTimeZone) !== `${formatCalendarDate(date)}T${slot.time}`) continue;
        const key = localMinuteKey(instant, timeZone);
        const dateKey = key.slice(0, 10);
        slotOccurrences.set(dateKey, [...(slotOccurrences.get(dateKey) ?? []), { source, instant, key }]);
      }
    }

  const days = enumerateDays(period.fetchStart, period.fetchEnd).map((date) => {
    const dateKey = formatCalendarDate(date);
    const entries: z.infer<typeof scheduleEntrySchema>[] = [];
    const occurrencesForDay = occurrences.filter(
      (occurrence) => formatCalendarDate(calendarDateForInstant(occurrence.at, timeZone)) === dateKey,
    );

    for (const { post, at, entryId, status, platforms, errorMessage } of occurrencesForDay) {
      const isPast = at <= now;
      entries.push({
        id: entryId,
        kind: "post",
        at: at.toISOString(),
        localTime: localTimeLabel(at, timeZone),
        isPast,
        postId: post.id,
        message: post.message,
        status,
        platforms,
        ...(post.workflowState && { workflowState: post.workflowState }),
        ...(post.webUrl && { webUrl: post.webUrl }),
        ...(bigBang &&
          post.category && {
            category: { name: post.category.name, color: post.category.color, paused: post.category.paused },
          }),
        // An error can quote YouTube's response.
        errorMessage: post.webUrl ? null : errorMessage,
      });

      if (dateKey >= periodStartKey && dateKey < periodEndKey) {
        switch (status) {
          case "draft": {
            plannedCount += 1;
            break;
          }
          case "canceled": {
            canceledCount += 1;
            break;
          }
          case "failed": {
            summary.failedCount += 1;
            break;
          }
          case "published": {
            summary.publishedCount += 1;
            break;
          }
          default: {
            summary.scheduledCount += 1;
          }
        }
        if (isPast) summary.pastCount += 1;
      }
    }

    for (const marker of markers) {
      if (formatCalendarDate(calendarDateForInstant(marker.scheduledFor, timeZone)) !== dateKey) continue;
      const isPast = marker.scheduledFor <= now;
      entries.push({
        id: `external:${marker.id}`,
        kind: "external",
        at: marker.scheduledFor.toISOString(),
        localTime: localTimeLabel(marker.scheduledFor, timeZone),
        isPast,
        postId: null,
        message: marker.message,
        status: "external",
        platforms: ["threads"],
        errorMessage: null,
        threadsSchedule: { handle: marker.handle, url: marker.threadsUrl },
      });
      if (dateKey >= periodStartKey && dateKey < periodEndKey) {
        if (isPast) summary.pastCount += 1;
        else summary.scheduledCount += 1;
      }
    }

    for (const { source, instant, key } of slotOccurrences.get(dateKey) ?? []) {
      const occupied = source.accountId ? occupiedByAccount.get(source.accountId)?.has(key) : occupiedMinutes.has(key);
      if (occupied) continue;
      const isPast = instant <= now;
      entries.push({
        id: source.accountId ? `slot:${key}:${source.accountId}` : `slot:${key}`,
        kind: "slot",
        at: instant.toISOString(),
        localTime: localTimeLabel(instant, timeZone),
        isPast,
        postId: null,
        message: null,
        status: "open",
        platforms: source.platform ? [source.platform] : [],
        errorMessage: null,
      });
      if (!isPast && dateKey >= periodStartKey && dateKey < periodEndKey) {
        summary.openSlotCount += 1;
      }
    }

    entries.sort((left, right) => left.at.localeCompare(right.at));
    return {
      date: dateKey,
      weekday: formatCalendarLabel(date, { weekday: "long" }),
      weekdayShort: formatCalendarLabel(date, { weekday: "short" }),
      dayNumber: date.day,
      inPeriod: dateKey >= periodStartKey && dateKey < periodEndKey,
      isToday: dateKey === formatCalendarDate(today),
      entries,
    };
  });

  return {
    kind: "schedule",
    ...(choices && { workspaceChoices: choices, workspace: team?.workspace ?? choices[0] }),
    ...(team
      ? { workspacePermissions: team.permissions }
      : { canReadAccounts: hasMcpScope(context.scope, "accounts:read"), hasPostingSlots }),
    view: input.view,
    anchorDate: formatCalendarDate(anchor),
    previousAnchorDate: formatCalendarDate(getNavigationAnchor(input.view, anchor, -1)),
    nextAnchorDate: formatCalendarDate(getNavigationAnchor(input.view, anchor, 1)),
    todayAnchorDate: formatCalendarDate(today),
    timeZone: timeZone,
    periodLabel: getPeriodLabel(input.view, period.periodStart, period.periodEnd),
    rangeStart: rangeStart.toISOString(),
    rangeEnd: rangeEnd.toISOString(),
    days,
    summary: { ...summary, ...(team && { plannedCount, canceledCount }) },
    ...(!connected && { connectAccountsUrl: getConnectAccountsUrl() }),
  };
}
