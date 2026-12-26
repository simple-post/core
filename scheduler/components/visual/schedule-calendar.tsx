"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";

import { format } from "date-fns";
import { AlertCircle, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Clock3, Plus } from "lucide-react";

import { useUiTranslation } from "@/lib/i18n/client";
import { localizedSchedulePeriod } from "@/lib/i18n/presentation";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { cn } from "@/lib/utils";

import { PlatformIconBadge } from "../platform-icons";
import { CategoryColorDot } from "../scheduling/post-category-badge";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
export type CalendarView = "month" | "week" | "day";
export type CalendarPostData = {
  id: string;
  message: string;
  seriesName?: string;
  status: string;
  platforms?: string[];
  accountIds?: string[];
  errorMessage?: string | null;
  details?: ReactNode;
  /** What opening the post does, when it is not the usual thing. */
  hint?: string;
  /** Category colour id and name (BIGBANG); drawn as a dot. */
  categoryColor?: string | null;
  categoryName?: string | null;
  categoryPaused?: boolean;
  threadsSchedule?: { handle: string; url: string; open?: () => void };
};
export interface DayEntry {
  key: string;
  time: Date;
  timeLabel?: string;
  isPast?: boolean;
  isSlot: boolean;
  posts: CalendarPostData[];
  /** Account-specific open slot (BIGBANG): platforms of the accounts this marker is for. */
  slotPlatforms?: string[];
  slotAccountIds?: string[];
  /** Minute key used for the "create at this time" link when `key` carries more than the minute. */
  slotKey?: string;
}
export type CalendarAction =
  | { kind: "post"; id: string }
  | { kind: "slot"; id: string; platforms?: string[]; accountIds?: string[] }
  | { kind: "settings" }
  | { kind: "create"; day?: Date };
export type CalendarActionProps = { target: CalendarAction; children: ReactNode; className?: string; title?: string };
const Actions = createContext<{
  renderAction: (props: CalendarActionProps) => ReactNode;
  slotHint: string;
  allowCreate: boolean;
} | null>(null);
function useCalendarActions() {
  const value = useContext(Actions);
  if (!value) throw new Error("Calendar actions missing");
  return value;
}
function Action(props: CalendarActionProps) {
  const { renderAction: Render } = useCalendarActions();
  return Render(props);
}
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((label, day) => ({ label, day }));
const CALENDAR_VIEWS = ["month", "week", "day"] as const;
const DISPLAY_DATE_FORMATS = {
  "EEEE, MMMM d, yyyy": { weekday: "long", year: "numeric", month: "long", day: "numeric" },
  "EEEE, MMMM d": { weekday: "long", month: "long", day: "numeric" },
  "MMMM d": { month: "long", day: "numeric" },
  "MMMM d, yyyy": { year: "numeric", month: "long", day: "numeric" },
  EEE: { weekday: "short" },
  EEEE: { weekday: "long" },
  "h:mm a": { hour: "numeric", minute: "2-digit" },
  "EEEE, MMMM d 'at' h:mm a": { weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" },
} satisfies Record<string, Intl.DateTimeFormatOptions>;

function useCalendarCopy() {
  const { locale, t } = useUiTranslation();
  const date = (value: Date, pattern: keyof typeof DISPLAY_DATE_FORMATS) =>
    locale === "en"
      ? format(value, pattern)
      : new Intl.DateTimeFormat(locale, DISPLAY_DATE_FORMATS[pattern]).format(value);
  return { t, locale, date, number: (value: number) => new Intl.NumberFormat(locale).format(value) };
}

function isCalendarView(value: string): value is CalendarView {
  return ["month", "week", "day"].includes(value);
}
function dayKey(date: Date) {
  return format(date, "yyyy-MM-dd");
}
function isSameDay(a: Date, b: Date) {
  return dayKey(a) === dayKey(b);
}
export interface ScheduleCalendarViewProps {
  view: CalendarView;
  periodLabel: string;
  range: { days: Date[]; periodStart: Date };
  anchorDate: Date;
  now: Date;
  entriesByDay: Map<string, DayEntry[]>;
  summary?: { open: number; scheduled: number; posted: number; failed?: number };
  isLoading?: boolean;
  showEmptySlots?: boolean;
  help?: ReactNode;
  setAnchorDate: (date: Date) => void;
  setView: (view: CalendarView) => void;
  move: (direction: -1 | 1) => void;
  onToday: () => void;
  renderAction: (props: CalendarActionProps) => ReactNode;
  slotHint?: string;
  allowCreate?: boolean;
  onOpenDay?: (date: Date) => void;
}
export function ScheduleCalendarView(props: ScheduleCalendarViewProps) {
  const { t } = useUiTranslation();
  return (
    <Actions.Provider
      value={{
        allowCreate: props.allowCreate ?? true,
        renderAction: props.renderAction,
        slotHint: props.slotHint ?? t("createAndSchedule"),
      }}>
      <div className="simplepost-visual">
        <CalendarBody {...props} />
      </div>
    </Actions.Provider>
  );
}
/**
 * On phones the week is a long list, so "Today" also has to scroll to the day.
 * The week may still have to load first; then the scroll waits for the day to appear.
 */
function useScrollToToday(onToday: () => void) {
  const body = useRef<HTMLDivElement>(null);
  const pending = useRef(false);
  const scroll = () => {
    const today = body.current?.querySelector<HTMLElement>("[data-calendar-today]");
    // The phone list is hidden on wider screens.
    if (!pending.current || !today?.offsetParent) return;
    pending.current = false;
    today.scrollIntoView({ block: "start" });
  };
  useEffect(scroll);
  return {
    body,
    showToday: () => {
      pending.current = true;
      onToday();
      window.requestAnimationFrame(scroll);
    },
  };
}
function CalendarBody({
  view,
  periodLabel,
  range,
  anchorDate,
  now,
  entriesByDay,
  summary,
  isLoading,
  showEmptySlots,
  help,
  setAnchorDate,
  setView,
  move,
  onToday,
  onOpenDay,
}: ScheduleCalendarViewProps) {
  const { t, locale } = useCalendarCopy();
  const { body, showToday } = useScrollToToday(onToday);
  const displayPeriod = localizedSchedulePeriod(
    {
      view,
      periodLabel,
      days: range.days.map((day) => ({
        date: dayKey(day),
        inPeriod: view !== "month" || day.getMonth() === range.periodStart.getMonth(),
      })),
    },
    locale,
  );
  return (
    <div
      ref={body}
      className="overflow-hidden rounded-2xl border border-border bg-card shadow-[0_18px_55px_rgba(0,0,0,0.16)]">
      <div className="p-3 sm:p-4">
        {help}
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex min-w-0 items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              aria-label={locale === "en" ? `Previous ${view}` : t("previousPeriod")}
              className="h-10 w-10 shrink-0 p-0 sm:h-9 sm:w-9"
              onClick={() => move(-1)}>
              <ChevronLeft className="h-4 w-4 rtl:rotate-180" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              aria-label={locale === "en" ? `Next ${view}` : t("nextPeriod")}
              className="h-10 w-10 shrink-0 p-0 sm:h-9 sm:w-9"
              onClick={() => move(1)}>
              <ChevronRight className="h-4 w-4 rtl:rotate-180" />
            </Button>

            <h3 className="min-w-0 flex-1 px-1 text-sm leading-tight font-semibold tracking-[-0.01em] text-foreground wrap-anywhere sm:truncate sm:text-base">
              {displayPeriod}
            </h3>

            <Button
              variant="outline"
              size="sm"
              className="ms-1 h-9 shrink-0 px-3 text-xs sm:text-sm"
              onClick={showToday}>
              {t("today")}
            </Button>
          </div>

          <ToggleGroup
            type="single"
            value={view}
            onValueChange={(value) => {
              if (isCalendarView(value)) setView(value);
            }}
            aria-label={t("calendarView")}
            className="grid w-full grid-cols-3 rounded-xl border border-border bg-background/50 p-1 lg:w-auto">
            {CALENDAR_VIEWS.map((option) => (
              <ToggleGroupItem
                key={option}
                value={option}
                aria-label={locale === "en" ? `${t(option)} view` : t(option)}
                className={cn(
                  "h-9 rounded-lg border-0 px-4 text-xs font-medium transition-all first:rounded-lg last:rounded-lg sm:text-sm",
                  view === option
                    ? "border border-border bg-secondary text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}>
                {t(option)}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>

        {summary && (
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-[11px] text-muted-foreground sm:text-xs">
            <SummaryItem tone="open" count={summary.open} label={locale === "en" ? "open" : t("openSlots")} />
            <SummaryItem
              tone="scheduled"
              count={summary.scheduled}
              label={locale === "en" ? "scheduled" : t("postScheduled")}
            />
            <SummaryItem tone="posted" count={summary.posted} label={locale === "en" ? "posted" : t("postPublished")} />
            {summary.failed ? (
              <SummaryItem tone="failed" count={summary.failed} label={locale === "en" ? "failed" : t("postFailed")} />
            ) : null}
          </div>
        )}
      </div>

      {showEmptySlots ? (
        <div className="border-t border-border bg-background/20 px-4 py-2.5 text-xs text-muted-foreground">
          {t("noSlots", { settings: "⟦settings⟧" })
            .split(/(⟦settings⟧)/)
            .map((part, index) =>
              part === "⟦settings⟧" ? (
                <Action
                  key={index}
                  target={{ kind: "settings" }}
                  className="inline-block rounded-sm align-baseline font-medium text-foreground underline underline-offset-2 hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current">
                  {t("settings")}
                </Action>
              ) : (
                <span key={index}>{part}</span>
              ),
            )}
        </div>
      ) : null}

      <div className="border-t border-border">
        {isLoading ? (
          <CalendarSkeleton view={view} />
        ) : view === "month" ? (
          <MonthView
            days={range.days}
            monthStart={range.periodStart}
            selectedDate={anchorDate}
            entriesByDay={entriesByDay}
            now={now}
            onSelectDay={setAnchorDate}
            onOpenDay={(date) => {
              if (onOpenDay) onOpenDay(date);
              else {
                setAnchorDate(date);
                setView("day");
              }
            }}
          />
        ) : view === "week" ? (
          <WeekView
            days={range.days}
            entriesByDay={entriesByDay}
            now={now}
            onOpenDay={(date) => {
              if (onOpenDay) onOpenDay(date);
              else {
                setAnchorDate(date);
                setView("day");
              }
            }}
          />
        ) : (
          <DayAgenda
            day={range.periodStart}
            entries={entriesByDay.get(dayKey(range.periodStart)) ?? []}
            now={now}
            showHeader={false}
            emptyAction
          />
        )}
      </div>
    </div>
  );
}

function SummaryItem({
  tone,
  count,
  label,
}: {
  tone: "open" | "scheduled" | "posted" | "failed";
  count: number;
  label: string;
}) {
  const { number } = useCalendarCopy();
  return (
    <span className="flex items-center gap-1.5">
      <span
        className={cn(
          "h-2 w-2 rounded-full",
          tone === "open" && "border border-primary/70 bg-transparent",
          tone === "scheduled" && "bg-primary",
          tone === "posted" && "bg-muted-foreground/60",
          tone === "failed" && "bg-destructive",
        )}
      />
      <span className="tabular-nums text-foreground">{number(count)}</span> {label}
    </span>
  );
}

function CalendarSkeleton({ view }: { view: CalendarView }) {
  if (view === "day") {
    return (
      <div className="space-y-3 p-4 sm:p-6">
        {[0, 1, 2].map((row) => (
          <Skeleton key={row} className="h-20 w-full rounded-xl" />
        ))}
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-2 p-3 md:grid-cols-7 md:gap-0 md:p-0">
      {Array.from({ length: view === "week" ? 7 : 14 }, (_, index) => (
        <Skeleton key={index} className="h-20 w-full rounded-lg md:h-28 md:rounded-none" />
      ))}
    </div>
  );
}

function MonthView({
  days,
  monthStart,
  selectedDate,
  entriesByDay,
  now,
  onSelectDay,
  onOpenDay,
}: {
  days: Date[];
  monthStart: Date;
  selectedDate: Date;
  entriesByDay: Map<string, DayEntry[]>;
  now: Date;
  onSelectDay: (date: Date) => void;
  onOpenDay: (date: Date) => void;
}) {
  const { date, number, t } = useCalendarCopy();
  const selectedEntries = entriesByDay.get(dayKey(selectedDate)) ?? [];

  return (
    <>
      <div className="md:hidden">
        <WeekdayHeader compact />
        <div className="grid grid-cols-7 gap-y-1 px-2 py-2">
          {days.map((day) => {
            const entries = entriesByDay.get(dayKey(day)) ?? [];
            const inMonth = day.getMonth() === monthStart.getMonth();
            const isSelected = isSameDay(day, selectedDate);
            const isToday = isSameDay(day, now);

            return (
              <button
                key={dayKey(day)}
                type="button"
                aria-label={date(day, "EEEE, MMMM d, yyyy")}
                aria-pressed={isSelected}
                onClick={() => onSelectDay(day)}
                className={cn(
                  "mx-auto flex h-11 w-full max-w-11 flex-col items-center justify-center gap-1 rounded-xl text-xs tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  isSelected ? "bg-secondary text-foreground" : "text-muted-foreground hover:bg-secondary/60",
                  !inMonth && "opacity-35",
                )}>
                <span
                  className={cn(
                    "flex h-5 w-5 items-center justify-center rounded-full",
                    isToday && "bg-primary font-semibold text-primary-foreground",
                  )}>
                  {number(day.getDate())}
                </span>
                <EntryMarkers entries={entries} now={now} />
              </button>
            );
          })}
        </div>
        <div className="border-t border-border">
          <DayAgenda
            day={selectedDate}
            entries={selectedEntries}
            now={now}
            showHeader
            emptyAction
            onOpenDay={onOpenDay}
          />
        </div>
      </div>

      <div className="hidden md:block">
        <WeekdayHeader />
        <div className="grid grid-cols-7">
          {days.map((day, index) => {
            const entries = entriesByDay.get(dayKey(day)) ?? [];
            const inMonth = day.getMonth() === monthStart.getMonth();
            const isToday = isSameDay(day, now);
            const hiddenCount = Math.max(0, entries.length - 3);

            return (
              <div
                key={dayKey(day)}
                className={cn(
                  "min-h-28 space-y-1.5 border-border p-2 lg:min-h-32",
                  index % 7 !== 0 && "border-s",
                  index >= 7 && "border-t",
                  !inMonth && "bg-background/30",
                  isToday && "bg-primary/[0.025]",
                )}>
                <div className="flex items-center justify-between">
                  <button
                    type="button"
                    aria-label={t("openDay", { date: date(day, "MMMM d") })}
                    onClick={() => onOpenDay(day)}
                    className={cn(
                      "flex h-7 min-w-7 items-center justify-center rounded-full px-1.5 text-xs tabular-nums transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      isToday
                        ? "bg-primary font-semibold text-primary-foreground hover:bg-primary/90"
                        : "text-muted-foreground",
                      !inMonth && !isToday && "opacity-50",
                    )}>
                    {number(day.getDate())}
                  </button>
                </div>

                {entries.slice(0, 3).map((entry) => (
                  <CalendarEntry key={entry.key} entry={entry} now={now} variant="compact" />
                ))}
                {hiddenCount > 0 ? (
                  <button
                    type="button"
                    onClick={() => onOpenDay(day)}
                    className="w-full rounded-md px-1.5 py-1 text-start text-[11px] font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground">
                    {t("calendarMore", { count: hiddenCount })}
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}

function WeekdayHeader({ compact = false }: { compact?: boolean }) {
  const { locale } = useCalendarCopy();
  return (
    <div className={cn("grid grid-cols-7 border-b border-border bg-background/25", compact && "border-b-0 px-2 pt-2")}>
      {WEEKDAYS.map(({ day, label }) => (
        <div
          key={day}
          className={cn(
            "py-2 text-center text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground",
            !compact && "px-2",
          )}>
          {locale === "en"
            ? compact
              ? label.slice(0, 1)
              : label
            : new Intl.DateTimeFormat(locale, { weekday: compact ? "narrow" : "short", timeZone: "UTC" }).format(
                new Date(Date.UTC(2026, 0, 5 + day)),
              )}
        </div>
      ))}
    </div>
  );
}

function EntryMarkers({ entries, now }: { entries: DayEntry[]; now: Date }) {
  if (entries.length === 0) return <span className="h-1" />;

  return (
    <span className="flex h-1 items-center gap-0.5" aria-hidden="true">
      {entries.slice(0, 3).map((entry) => {
        const post = entry.posts[0];
        return (
          <span
            key={entry.key}
            className={cn(
              "h-1 w-1 rounded-full",
              entry.posts.length === 0 &&
                !(entry.isPast ?? entry.time <= now) &&
                "border border-primary bg-transparent",
              entry.posts.length === 0 && (entry.isPast ?? entry.time <= now) && "bg-muted-foreground/30",
              post?.status === "failed" && "bg-destructive",
              post?.status === "published" && "bg-muted-foreground",
              post && post.status !== "failed" && post.status !== "published" && "bg-primary",
            )}
          />
        );
      })}
    </span>
  );
}

function WeekView({
  days,
  entriesByDay,
  now,
  onOpenDay,
}: {
  days: Date[];
  entriesByDay: Map<string, DayEntry[]>;
  now: Date;
  onOpenDay: (date: Date) => void;
}) {
  const { date, number, t } = useCalendarCopy();
  const { copy } = useUiCopy();
  const [showEarlier, setShowEarlier] = useState(false);
  // Phones list the days below each other: start with today and keep the days before it one tap away.
  const today = Math.max(
    0,
    days.findIndex((day) => isSameDay(day, now)),
  );
  return (
    <>
      <div className="divide-y divide-border md:hidden">
        {today > 0 && (
          <button
            type="button"
            aria-expanded={showEarlier}
            onClick={() => setShowEarlier((shown) => !shown)}
            className="flex min-h-11 w-full items-center justify-between gap-2 px-4 text-start text-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
            {copy("Earlier this week")}
            <ChevronDown aria-hidden className={cn("size-4 transition-transform", showEarlier && "rotate-180")} />
          </button>
        )}
        {(showEarlier ? days : days.slice(today)).map((day) => (
          <div
            key={dayKey(day)}
            data-calendar-today={isSameDay(day, now) ? "" : undefined}
            // Leaves room for the app's sticky header.
            className="scroll-mt-28">
            <DayAgenda
              day={day}
              entries={entriesByDay.get(dayKey(day)) ?? []}
              now={now}
              showHeader
              onOpenDay={onOpenDay}
            />
          </div>
        ))}
      </div>

      <div className="hidden grid-cols-7 md:grid">
        {days.map((day, index) => {
          const entries = entriesByDay.get(dayKey(day)) ?? [];
          const isToday = isSameDay(day, now);
          return (
            <div
              key={dayKey(day)}
              className={cn("min-h-72 border-border", index !== 0 && "border-s", isToday && "bg-primary/[0.025]")}>
              <button
                type="button"
                aria-label={t("openDay", { date: date(day, "EEEE, MMMM d") })}
                onClick={() => onOpenDay(day)}
                className="w-full border-b border-border bg-background/25 px-2 py-3 text-center transition-colors hover:bg-secondary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                <div className="text-[10px] font-medium uppercase tracking-[0.1em] text-muted-foreground">
                  {date(day, "EEE")}
                </div>
                <div
                  className={cn(
                    "mx-auto mt-1 flex h-7 w-7 items-center justify-center rounded-full text-sm font-semibold tabular-nums",
                    isToday ? "bg-primary text-primary-foreground" : "text-foreground",
                  )}>
                  {number(day.getDate())}
                </div>
              </button>

              <div className="space-y-1.5 p-2">
                {entries.length > 0 ? (
                  entries.map((entry) => <CalendarEntry key={entry.key} entry={entry} now={now} variant="compact" />)
                ) : (
                  <p className="px-1 py-3 text-center text-[11px] text-muted-foreground/60">{t("noActivity")}</p>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

function DayAgenda({
  day,
  entries,
  now,
  showHeader,
  emptyAction = false,
  onOpenDay,
}: {
  day: Date;
  entries: DayEntry[];
  now: Date;
  showHeader: boolean;
  emptyAction?: boolean;
  onOpenDay?: (date: Date) => void;
}) {
  const { date, number, t } = useCalendarCopy();
  const { copy } = useUiCopy();
  const { allowCreate } = useCalendarActions();
  const showCreate = emptyAction && allowCreate;
  const isToday = isSameDay(day, now);
  const itemCount = entries.reduce((count, entry) => count + Math.max(1, entry.posts.length), 0);
  const compactEmpty = showHeader && !emptyAction && entries.length === 0;

  return (
    <section
      className={cn(
        "p-3 sm:p-4",
        compactEmpty && "max-sm:flex max-sm:items-center max-sm:justify-between max-sm:gap-2",
      )}
      aria-label={date(day, "EEEE, MMMM d")}>
      {showHeader ? (
        <div className={cn("mb-3 flex min-w-0 items-center gap-3", compactEmpty && "max-sm:mb-0")}>
          <button
            type="button"
            disabled={!onOpenDay}
            aria-label={onOpenDay ? t("openDay", { date: date(day, "EEEE, MMMM d") }) : undefined}
            onClick={() => onOpenDay?.(day)}
            className={cn(
              "flex h-10 w-10 shrink-0 flex-col items-center justify-center rounded-xl border border-border bg-background/40 transition-colors",
              onOpenDay &&
                "hover:border-primary/30 hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              isToday && "border-primary/30 bg-primary/10",
            )}>
            <span className="text-[9px] font-semibold uppercase leading-none tracking-[0.08em] text-muted-foreground">
              {date(day, "EEE")}
            </span>
            <span className={cn("mt-1 text-sm font-semibold leading-none tabular-nums", isToday && "text-primary")}>
              {number(day.getDate())}
            </span>
          </button>
          <div className="min-w-0">
            <h4 className="truncate text-sm font-semibold text-foreground">
              {isToday ? t("today") : date(day, "EEEE")}
            </h4>
            <p className="text-xs text-muted-foreground wrap-anywhere">{date(day, "MMMM d, yyyy")}</p>
          </div>
          {entries.length > 0 ? (
            <span className="ms-auto rounded-full bg-secondary px-2 py-1 text-[10px] tabular-nums text-muted-foreground">
              {t("calendarItemCount", { count: itemCount })}
            </span>
          ) : null}
        </div>
      ) : null}

      {entries.length > 0 ? (
        <div className="space-y-2">
          {entries.map((entry) => (
            <CalendarEntry key={entry.key} entry={entry} now={now} variant="agenda" />
          ))}
        </div>
      ) : (
        <div
          className={cn(
            "flex min-h-20 items-center justify-between gap-3 rounded-xl border border-dashed border-border px-4 py-3",
            !emptyAction && "min-h-0 border-0 px-1 py-1",
          )}>
          <div className={cn("min-w-0", compactEmpty && "max-sm:text-end")}>
            <p
              className={cn(
                "text-sm font-medium text-foreground/80",
                compactEmpty && "max-sm:text-xs max-sm:font-normal max-sm:text-muted-foreground",
              )}>
              {t("nothingPlanned")}
            </p>
            {showCreate ? <p className="mt-0.5 text-xs text-muted-foreground">{t("readyForNewPost")}</p> : null}
          </div>
          {showCreate ? (
            <Button asChild variant="outline" size="sm" className="h-9 shrink-0 px-3 text-xs">
              <Action target={{ kind: "create", day }}>
                <Plus className="h-3.5 w-3.5" />
                {copy("Add post")}
              </Action>
            </Button>
          ) : null}
        </div>
      )}
    </section>
  );
}

function CalendarEntry({ entry, now, variant }: { entry: DayEntry; now: Date; variant: "compact" | "agenda" }) {
  const { date, locale, t } = useCalendarCopy();
  const { slotHint } = useCalendarActions();
  const timeLabel =
    (locale === "en" ? entry.timeLabel : undefined) ??
    (Number.isFinite(entry.time.getTime()) ? date(entry.time, "h:mm a") : (entry.timeLabel ?? ""));

  if (entry.posts.length === 0) {
    const isPast = entry.isPast ?? entry.time <= now;

    if (variant === "compact") {
      if (isPast) {
        return (
          <div className="flex items-center gap-1 rounded-md border border-dashed border-border px-1.5 py-1 text-[10px] text-muted-foreground opacity-35">
            <span className="tabular-nums">{timeLabel}</span>
            <CalendarPlatforms platforms={entry.slotPlatforms} compact />
          </div>
        );
      }

      return (
        <Action
          target={{
            kind: "slot",
            id: entry.slotKey ?? entry.key,
            platforms: entry.slotPlatforms,
            accountIds: entry.slotAccountIds,
          }}
          title={t("scheduleForDate", { date: date(entry.time, "EEEE, MMMM d 'at' h:mm a") })}
          className="group flex items-center gap-1 rounded-md border border-dashed border-primary/40 px-1.5 py-1 text-[10px] text-muted-foreground transition-colors hover:border-primary hover:bg-primary/10 hover:text-primary">
          <span className="truncate tabular-nums">{timeLabel}</span>
          <CalendarPlatforms platforms={entry.slotPlatforms} compact />
          <Plus className="ms-auto h-3 w-3 shrink-0 opacity-60 transition-opacity group-hover:opacity-100" />
        </Action>
      );
    }

    if (isPast) {
      return (
        <div className="flex items-center gap-3 rounded-xl border border-dashed border-border px-3 py-3 opacity-45">
          <time className="w-16 shrink-0 text-xs font-medium tabular-nums text-muted-foreground">{timeLabel}</time>
          <Clock3 className="h-4 w-4 shrink-0 text-muted-foreground" />
          <span className="text-sm text-muted-foreground">{t("unusedSlot")}</span>
          <CalendarPlatforms platforms={entry.slotPlatforms} />
        </div>
      );
    }

    return (
      <Action
        target={{
          kind: "slot",
          id: entry.slotKey ?? entry.key,
          platforms: entry.slotPlatforms,
          accountIds: entry.slotAccountIds,
        }}
        className="group flex min-h-16 items-center gap-3 rounded-xl border border-dashed border-primary/40 bg-primary/[0.035] px-3 py-3 transition-all hover:border-primary hover:bg-primary/[0.075]">
        <time className="w-16 shrink-0 text-xs font-semibold tabular-nums text-primary">{timeLabel}</time>
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-primary/20 bg-primary/10 text-primary">
          <Plus className="h-4 w-4" />
        </span>
        <span className="min-w-0">
          <span className="block text-sm font-medium text-foreground">{t("openSlot")}</span>
          <span className="block truncate text-xs text-muted-foreground">{slotHint}</span>
          <CalendarPlatforms platforms={entry.slotPlatforms} />
        </span>
      </Action>
    );
  }

  return (
    <div
      className={cn(
        "grid gap-1.5",
        variant === "compact"
          ? "grid-cols-[repeat(auto-fit,minmax(min(100%,5rem),1fr))]"
          : "grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))]",
      )}>
      {entry.posts.map((post) => (
        <CalendarPost key={post.id} post={post} timeLabel={timeLabel} variant={variant} />
      ))}
    </div>
  );
}

function CalendarPlatforms({ platforms, compact = false }: { platforms?: string[]; compact?: boolean }) {
  const { t } = useCalendarCopy();
  if (!platforms?.length) return null;
  const unique = [
    ...new Set(platforms.map((platform) => (platform.toLowerCase() === "twitter" ? "x" : platform.toLowerCase()))),
  ];
  const shown = compact ? unique.slice(0, 3) : unique;
  return (
    <span aria-label={t("platforms")} className={cn("flex items-center flex-wrap gap-0.5", !compact && "mt-1")}>
      {shown.map((platform) => (
        <PlatformIconBadge
          key={platform}
          platform={platform}
          className={cn("border", compact ? "size-3.5" : "size-4")}
          iconClassName="text-[8px]"
        />
      ))}
      {shown.length < unique.length && (
        <span className="text-[10px]" title={unique.slice(shown.length).join(", ")}>
          +{unique.length - shown.length}
        </span>
      )}
    </span>
  );
}
function CalendarPost({
  post,
  timeLabel,
  variant,
}: {
  post: CalendarPostData;
  timeLabel: string;
  variant: "compact" | "agenda";
}) {
  const { t } = useCalendarCopy();
  const { copy } = useUiCopy();
  if (post.threadsSchedule) {
    const { handle, url, open } = post.threadsSchedule;
    return (
      <details
        className={cn(
          "min-w-0 rounded-md border border-dashed border-muted-foreground/50 bg-secondary/30",
          variant === "compact" ? "p-1.5 text-[11px]" : "p-3 text-sm",
        )}>
        <summary className="cursor-pointer">
          <time className="tabular-nums">{timeLabel}</time>
          {" · "}
          <PlatformIconBadge platform="threads" className="size-3.5 border" iconClassName="text-[8px]" />{" "}
          {t("scheduledInThreads")}
          <span className="block truncate" dir="auto">
            {post.message || `@${handle}`}
          </span>
        </summary>
        <p className="my-2">{t("threadsScheduleDetails", { handle: `@${handle}` })}</p>
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="underline"
          onClick={
            open
              ? (event) => {
                  event.preventDefault();
                  open();
                }
              : undefined
          }>
          {t("openInThreads")}
        </a>
      </details>
    );
  }
  const isFailed = post.status === "failed" || post.status === "past_due";
  const isPublished = post.status === "published";
  const isInactive = isPublished || post.status === "canceled" || post.status === "draft";
  const message = [
    post.categoryPaused && post.status === "scheduled" && copy("Paused"),
    post.message.trim() || post.seriesName?.trim() || t("untitledPost"),
  ]
    .filter(Boolean)
    .join(" · ");
  const statusLabels: Record<string, string> = {
    past_due: t("pastDue"),
    failed: t("postFailed"),
    published: t("postPublished"),
    pending: t("publishing"),
    draft: t("postDraft"),
    canceled: t("postCanceled"),
  };
  const statusLabel = statusLabels[post.status] ?? t("postScheduled");

  if (variant === "compact") {
    return (
      <Action
        target={{ kind: "post", id: post.id }}
        title={post.categoryName ? `${message} · ${post.categoryName}` : message}
        className={cn(
          "block min-w-0 rounded-md border px-1.5 py-1 text-[10px] transition-colors",
          isFailed
            ? "border-destructive/40 bg-destructive/10 text-destructive hover:bg-destructive/20"
            : isInactive
              ? "border-border bg-secondary text-muted-foreground hover:text-foreground"
              : "border-primary/40 bg-primary/10 text-primary hover:bg-primary/20",
        )}>
        <span className="flex min-w-0 flex-wrap items-center gap-1">
          {isFailed ? (
            <AlertCircle className="h-3 w-3 shrink-0" />
          ) : isPublished ? (
            <CheckCircle2 className="h-3 w-3 shrink-0" />
          ) : null}
          <span className="truncate tabular-nums">{timeLabel}</span>
          <CalendarPlatforms platforms={post.platforms} compact />
          {post.categoryColor ? <CategoryColorDot color={post.categoryColor} className="ms-auto" /> : null}
        </span>
        <span className="mt-1 block truncate text-xs" dir="auto">
          {message}
        </span>
        {post.details}
        {post.hint && <span className="block truncate underline underline-offset-2">{post.hint}</span>}
      </Action>
    );
  }

  return (
    <Action
      target={{ kind: "post", id: post.id }}
      className={cn(
        "group flex min-h-16 min-w-0 items-center gap-2 rounded-xl border px-3 py-3 transition-colors sm:gap-3",
        isFailed
          ? "border-destructive/35 bg-destructive/[0.06] hover:bg-destructive/10"
          : isInactive
            ? "border-border bg-background/25 hover:bg-secondary/70"
            : "border-primary/25 bg-primary/[0.035] hover:border-primary/40 hover:bg-primary/[0.07]",
      )}>
      <time
        className={cn(
          "w-14 shrink-0 text-xs font-semibold tabular-nums sm:w-16",
          isFailed ? "text-destructive" : isPublished ? "text-muted-foreground" : "text-primary",
        )}>
        {timeLabel}
      </time>
      <span
        className={cn(
          "flex size-7 shrink-0 items-center justify-center rounded-lg border sm:size-8",
          isFailed && "border-destructive/20 bg-destructive/10 text-destructive",
          isPublished && "border-border bg-secondary text-muted-foreground",
          !isFailed && !isPublished && "border-primary/20 bg-primary/10 text-primary",
        )}>
        {isFailed ? (
          <AlertCircle className="h-4 w-4" />
        ) : isPublished ? (
          <CheckCircle2 className="h-4 w-4" />
        ) : (
          <Clock3 className="h-4 w-4" />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span
          className="line-clamp-2 text-sm font-medium text-foreground wrap-anywhere sm:line-clamp-none sm:block sm:truncate"
          dir="auto">
          {message}
        </span>
        <span className={cn("mt-0.5 block text-[11px]", isFailed ? "text-destructive" : "text-muted-foreground")}>
          {post.details ?? statusLabel}
          {post.hint && <span className="block underline underline-offset-2">{post.hint}</span>}
        </span>
        {post.categoryName ? (
          <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
            <CategoryColorDot color={post.categoryColor} />
            <span className="truncate" dir="auto">
              {post.categoryName}
            </span>
          </span>
        ) : null}
        <CalendarPlatforms platforms={post.platforms} />
        {post.errorMessage ? <span className="mt-1 block text-xs text-destructive">{post.errorMessage}</span> : null}
      </span>
      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground opacity-50 transition-transform group-hover:translate-x-0.5" />
    </Action>
  );
}
