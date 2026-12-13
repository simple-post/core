import { z } from "zod";

import { PostsModel } from "@/lib/db";
import { hasMcpScope } from "@/lib/mcp/config";
import { getConnectAccountsUrl, hasConnectedAccounts } from "@/lib/mcp/connect-guidance";
import type { McpToolAuthContext } from "@/lib/mcp/server";
import { mcpWorkspaceId } from "@/lib/mcp/workspace-scope";
import { localDateTime } from "@/lib/posting/local-date-time";
import { getUserPostingSlots } from "@/lib/posting-slots/settings";
import { prisma } from "@/lib/prisma";
import { listThreadsScheduleMarkers } from "@/lib/threads-schedule-markers";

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
    .default("UTC")
    .describe("IANA timezone used for calendar boundaries and recurring posting slots, such as Europe/Berlin."),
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

type CalendarDate = {
  year: number;
  month: number;
  day: number;
};

type ZonedParts = CalendarDate & {
  hour: number;
  minute: number;
};

function validateTimeZone(timeZone: string): void {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date());
  } catch {
    throw new Error(`Unsupported timezone: ${timeZone}`);
  }
}

function parseCalendarDate(value: string): CalendarDate {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) throw new Error("date must use YYYY-MM-DD");
  const [, year, month, day] = match.map(Number);
  const candidate = new Date(Date.UTC(year, month - 1, day));
  if (candidate.getUTCFullYear() !== year || candidate.getUTCMonth() !== month - 1 || candidate.getUTCDate() !== day) {
    throw new Error("date must be a real calendar date");
  }
  return { year, month, day };
}

function calendarDateToUtc(date: CalendarDate): Date {
  return new Date(Date.UTC(date.year, date.month - 1, date.day));
}

function formatCalendarDate(date: CalendarDate): string {
  return `${String(date.year).padStart(4, "0")}-${String(date.month).padStart(2, "0")}-${String(date.day).padStart(
    2,
    "0",
  )}`;
}

function addCalendarDays(date: CalendarDate, days: number): CalendarDate {
  const next = calendarDateToUtc(date);
  next.setUTCDate(next.getUTCDate() + days);
  return { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate() };
}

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

function calendarDateForInstant(instant: Date, timeZone: string): CalendarDate {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    year: Number(value.year),
    month: Number(value.month),
    day: Number(value.day),
  };
}

function zonedPartsForInstant(instant: Date, timeZone: string): ZonedParts {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    year: Number(value.year),
    month: Number(value.month),
    day: Number(value.day),
    hour: Number(value.hour),
    minute: Number(value.minute),
  };
}

function zonedDateTimeToInstant(date: CalendarDate, time: string, timeZone: string): Date {
  const match = /^(\d{2}):(\d{2})$/.exec(time);
  if (!match) throw new Error(`Invalid posting slot time: ${time}`);
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const target = Date.UTC(date.year, date.month - 1, date.day, hour, minute);
  let guess = target;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const actual = zonedPartsForInstant(new Date(guess), timeZone);
    const actualAsUtc = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute);
    const difference = target - actualAsUtc;
    if (difference === 0) break;
    guess += difference;
  }

  return new Date(guess);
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
  const startLabel = formatCalendarLabel(start, { month: "short", day: "numeric" });
  const endLabel = formatCalendarLabel(lastDay, {
    month: start.month === lastDay.month ? undefined : "short",
    day: "numeric",
    year: "numeric",
  });
  return `${startLabel}–${endLabel}`;
}

function getNavigationAnchor(view: ScheduleView, anchor: CalendarDate, direction: -1 | 1): CalendarDate {
  if (view === "month") return addCalendarMonths(anchor, direction);
  return addCalendarDays(anchor, direction * (view === "week" ? 7 : 1));
}

function localMinuteKey(instant: Date, timeZone: string): string {
  const parts = zonedPartsForInstant(instant, timeZone);
  return `${formatCalendarDate(parts)}T${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
}

function localTimeLabel(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
  }).format(instant);
}

function enumerateDays(start: CalendarDate, end: CalendarDate): CalendarDate[] {
  const days: CalendarDate[] = [];
  for (let cursor = start; formatCalendarDate(cursor) < formatCalendarDate(end); cursor = addCalendarDays(cursor, 1)) {
    days.push(cursor);
  }
  return days;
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

async function loadPersonalCalendar(userId: string, rangeStart: Date, rangeEnd: Date) {
  const repository = new PostsModel(userId);
  const [slots, posts, connected, markers] = await Promise.all([
    getUserPostingSlots(userId),
    repository.getPostsBetween(rangeStart, rangeEnd),
    hasConnectedAccounts(userId),
    listThreadsScheduleMarkers(userId, rangeStart, rangeEnd),
  ]);

  const accountIds = [...new Set(posts.flatMap((post) => post.accountIds))];
  const accounts =
    accountIds.length === 0
      ? []
      : await prisma.connectedAccount.findMany({
          where: { userId, workspaceId: null, id: { in: accountIds } },
          select: { id: true, platform: true },
        });
  const platformByAccount = new Map(accounts.map((account) => [account.id, account.platform]));
  return {
    slots,
    connected,
    markers,
    posts: posts.map((post) => ({
      ...post,
      platforms: [...new Set(post.accountIds.flatMap((id) => platformByAccount.get(id) ?? []))],
      workflowState: undefined,
    })),
  };
}

export async function getEditorScheduleSlots(userId: string, timeZone: string, excludePostId?: string) {
  const now = new Date();
  const today = calendarDateForInstant(now, timeZone);
  const finalDay = addCalendarDays(today, 60);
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
  const posts =
    upcoming.length === 0
      ? []
      : await prisma.post.findMany({
          where: {
            userId,
            workspaceReviewId: null,
            status: "scheduled",
            id: { not: excludePostId },
            scheduledFor: { gte: now, lt: new Date(upcoming.at(-1)![1].getTime() + 60_000) },
          },
          select: { scheduledFor: true },
        });
  const occupied = new Set(
    posts.flatMap((post) => (post.scheduledFor ? [localDateTime(post.scheduledFor, timeZone)] : [])),
  );
  return {
    hasConfiguredSlots: slots.length > 0,
    slots: upcoming.map(([key, instant]) => ({ date: instant.toISOString(), booked: occupied.has(key) })),
  };
}

export async function getSchedule(
  userId: string,
  input: z.infer<typeof showScheduleSchema>,
  access: Omit<McpToolAuthContext, "userId"> = {},
): Promise<z.infer<typeof showScheduleOutputSchema>> {
  const context = { ...access, userId };
  validateTimeZone(input.timeZone);
  const now = new Date();
  const today = calendarDateForInstant(now, input.timeZone);
  const anchor = input.date ? parseCalendarDate(input.date) : today;
  const period = getPeriod(input.view, anchor);
  const rangeStart = zonedDateTimeToInstant(period.fetchStart, "00:00", input.timeZone);
  const rangeEnd = zonedDateTimeToInstant(period.fetchEnd, "00:00", input.timeZone);
  const [choices, team] = await Promise.all([
    scheduleWorkspaceChoices(context),
    input.workspaceId ? loadTeamCalendar(context, input.workspaceId, rangeStart, rangeEnd) : undefined,
  ]);
  const { slots, posts, connected, markers } = team
    ? { slots: [], posts: team.posts, connected: true, markers: team.markers }
    : await loadPersonalCalendar(userId, rangeStart, rangeEnd);
  const occupiedMinutes = new Set(
    posts.flatMap((post) => (post.scheduledFor ? [localMinuteKey(post.scheduledFor, input.timeZone)] : [])),
  );

  const summary = {
    openSlotCount: 0,
    scheduledCount: 0,
    publishedCount: 0,
    failedCount: 0,
    pastCount: 0,
  };
  for (const marker of markers) occupiedMinutes.add(localMinuteKey(marker.scheduledFor, input.timeZone));
  let plannedCount = 0;
  let canceledCount = 0;
  const periodStartKey = formatCalendarDate(period.periodStart);
  const periodEndKey = formatCalendarDate(period.periodEnd);

  const days = enumerateDays(period.fetchStart, period.fetchEnd).map((date) => {
    const dateKey = formatCalendarDate(date);
    const entries: z.infer<typeof scheduleEntrySchema>[] = [];
    const postsForDay = posts.filter(
      (post) =>
        post.scheduledFor && formatCalendarDate(calendarDateForInstant(post.scheduledFor, input.timeZone)) === dateKey,
    );

    for (const post of postsForDay) {
      if (!post.scheduledFor) continue;
      const status = postStatus(post, now);
      const isPast = post.scheduledFor <= now;
      entries.push({
        id: `post:${post.id}`,
        kind: "post",
        at: post.scheduledFor.toISOString(),
        localTime: localTimeLabel(post.scheduledFor, input.timeZone),
        isPast,
        postId: post.id,
        message: post.message,
        status,
        platforms: post.platforms,
        ...(post.workflowState && { workflowState: post.workflowState }),
        errorMessage: post.errorMessage ?? null,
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
      if (formatCalendarDate(calendarDateForInstant(marker.scheduledFor, input.timeZone)) !== dateKey) continue;
      const isPast = marker.scheduledFor <= now;
      entries.push({
        id: `external:${marker.id}`,
        kind: "external",
        at: marker.scheduledFor.toISOString(),
        localTime: localTimeLabel(marker.scheduledFor, input.timeZone),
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

    for (const slot of slots) {
      const weekday = calendarDateToUtc(date).getUTCDay();
      if (!slot.weekdays.includes(weekday)) continue;
      const key = `${dateKey}T${slot.time}`;
      if (occupiedMinutes.has(key)) continue;
      const instant = zonedDateTimeToInstant(date, slot.time, input.timeZone);
      const isPast = instant <= now;
      entries.push({
        id: `slot:${key}`,
        kind: "slot",
        at: instant.toISOString(),
        localTime: localTimeLabel(instant, input.timeZone),
        isPast,
        postId: null,
        message: null,
        status: "open",
        platforms: [],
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
      : { canReadAccounts: hasMcpScope(context.scope, "accounts:read"), hasPostingSlots: slots.length > 0 }),
    view: input.view,
    anchorDate: formatCalendarDate(anchor),
    previousAnchorDate: formatCalendarDate(getNavigationAnchor(input.view, anchor, -1)),
    nextAnchorDate: formatCalendarDate(getNavigationAnchor(input.view, anchor, 1)),
    todayAnchorDate: formatCalendarDate(today),
    timeZone: input.timeZone,
    periodLabel: getPeriodLabel(input.view, period.periodStart, period.periodEnd),
    rangeStart: rangeStart.toISOString(),
    rangeEnd: rangeEnd.toISOString(),
    days,
    summary: { ...summary, ...(team && { plannedCount, canceledCount }) },
    ...(!connected && { connectAccountsUrl: getConnectAccountsUrl() }),
  };
}
