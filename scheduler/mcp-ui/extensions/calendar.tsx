import { useState } from "react";

import { format } from "date-fns";
import { CalendarDays, Settings2 } from "lucide-react";

import { localDateTime } from "@/lib/posting/local-date-time";

import { HelpLink } from "../../components/help-link";
import { PlatformIconBadge } from "../../components/platform-icons";
import { Button } from "../../components/ui/button";
import {
  ScheduleCalendarView,
  type CalendarActionProps,
  type DayEntry,
} from "../../components/visual/schedule-calendar";
import { workspaceHref } from "../../components/workspaces/workspace-href";
import { getCalendarRange, getPeriodLabel } from "../../lib/calendar-range";
import { useUiTranslation } from "../../lib/i18n/client";
import { useUiCopy } from "../../lib/i18n/use-ui-copy";
import { cn } from "../../lib/utils";
import { widgetOrigin } from "../widget-origin";

import type { ScheduleData, ScheduleEntry } from "../schedule";
export function PlatformBadge({ platform }: { platform: string }) {
  return <PlatformIconBadge platform={platform} />;
}
export function Calendar({
  data,
  busy,
  selectedId,
  onSelect,
  onNavigate,
  onSettings,
  onOpenLink,
  onCreate,
  dashboard = false,
}: {
  data: ScheduleData;
  busy: boolean;
  selectedId?: string;
  onSelect?: (entry: ScheduleEntry) => void;
  onNavigate: (input: Record<string, unknown>) => void;
  onSettings?: () => void;
  onOpenLink?: (url: string) => void;
  onCreate?: () => void;
  dashboard?: boolean;
}) {
  const { locale, t } = useUiTranslation();
  const { copy } = useUiCopy();
  const webUrlOf = (entry: ScheduleEntry) =>
    entry.postId && entry.platforms.includes("youtube")
      ? `${widgetOrigin}${workspaceHref(`/posts/${entry.postId}`, data.workspace?.id ?? undefined)}`
      : undefined;
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const entriesByDay = new Map<string, DayEntry[]>();
  const entries = new Map<string, ScheduleEntry>();
  for (const day of data.days) {
    entriesByDay.set(
      day.date,
      day.entries.map((entry) => {
        const { threadsSchedule } = entry;
        entries.set(entry.id, entry);
        // A staggered post has one entry per distinct time, all with the same
        // postId; those are addressed by their own entry id.
        const staggered = entry.postId !== null && entry.id !== `post:${entry.postId}`;
        if (entry.postId && !staggered) entries.set(entry.postId, entry);
        return {
          key: entry.id,
          // localTime is a display label (for example "5:00 PM"), not an ISO
          // time. Project the actual instant into the workspace's timezone for
          // the shared calendar, independently of the browser's timezone.
          time: new Date(localDateTime(new Date(entry.at), data.timeZone)),
          timeLabel: entry.localTime,
          isPast: entry.isPast,
          isSlot: entry.kind === "slot",
          posts:
            entry.kind === "slot"
              ? []
              : [
                  {
                    id: staggered ? entry.id : (entry.postId ?? entry.id),
                    message: entry.message ?? "",
                    status: entry.status,
                    platforms: entry.platforms,
                    errorMessage: entry.errorMessage,
                    categoryColor: entry.category?.color,
                    categoryName: entry.category?.name,
                    categoryPaused: entry.category?.paused,
                    threadsSchedule: threadsSchedule && {
                      ...threadsSchedule,
                      open: onOpenLink && (() => onOpenLink(threadsSchedule.url)),
                    },
                    hint: webUrlOf(entry) && onOpenLink ? copy("Open the web app") : undefined,
                    details: entry.workflowState && (
                      <span className="block truncate text-[10px] text-muted-foreground">{entry.workflowState}</span>
                    ),
                  },
                ],
        };
      }),
    );
  }
  const date = (value: string) => new Date(`${value}T12:00:00`);
  const Action = ({ target, children, className, title }: CalendarActionProps) => {
    const entry = "id" in target ? entries.get(target.id) : undefined;
    // Posts with YouTube can only be opened in the web app.
    const webUrl = entry && webUrlOf(entry);
    if (entry && !(webUrl ? onOpenLink : onSelect))
      return (
        <div className={className} title={title}>
          {children}
        </div>
      );
    if (target.kind === "create" && !onCreate) return null;
    return (
      <button
        type="button"
        disabled={busy}
        title={title}
        className={cn(
          className,
          target.kind !== "settings" && "w-full text-start",
          entry && entry.id === selectedId && "ring-2 ring-primary",
        )}
        aria-pressed={entry && !webUrl ? entry.id === selectedId : undefined}
        onClick={() => {
          if (webUrl) onOpenLink?.(webUrl);
          else if (entry) onSelect?.(entry);
          else if (target.kind === "settings") onSettings?.();
          else if (target.kind === "create") onCreate?.();
        }}>
        {children}
      </button>
    );
  };
  const days = data.view === "day" ? data.days.filter((day) => day.date === data.anchorDate) : data.days;
  const calendar = (
    <fieldset disabled={busy} className="min-w-0">
      <ScheduleCalendarView
        view={data.view}
        periodLabel={
          dashboard
            ? getPeriodLabel(data.view, getCalendarRange(data.view, date(data.anchorDate)), locale)
            : data.periodLabel
        }
        range={{ days: days.map((day) => date(day.date)), periodStart: date(data.anchorDate) }}
        anchorDate={date(selectedDay && days.some((day) => day.date === selectedDay) ? selectedDay : data.anchorDate)}
        now={date(data.todayAnchorDate)}
        entriesByDay={entriesByDay}
        summary={{
          open: data.summary.openSlotCount,
          scheduled: data.summary.scheduledCount,
          posted: data.summary.publishedCount,
          ...(!dashboard && { failed: data.summary.failedCount }),
        }}
        showEmptySlots={dashboard && Boolean(onSettings) && data.hasPostingSlots === false}
        help={
          dashboard ? (
            <HelpLink path="/scheduling" className="mb-3" onOpen={onOpenLink}>
              {copy("Calendar, timezones, and posting slots")}
            </HelpLink>
          ) : (
            <span className="block mb-3 text-xs text-muted-foreground">{data.timeZone}</span>
          )
        }
        setAnchorDate={(day) => setSelectedDay(format(day, "yyyy-MM-dd"))}
        setView={(view) => onNavigate({ view })}
        onOpenDay={(day) => onNavigate({ view: "day", date: format(day, "yyyy-MM-dd") })}
        move={(direction) => onNavigate({ date: direction < 0 ? data.previousAnchorDate : data.nextAnchorDate })}
        onToday={() => onNavigate({ date: data.todayAnchorDate })}
        renderAction={Action}
        slotHint={onSelect ? t("slotChatGpt") : t("slotAvailable")}
      />
    </fieldset>
  );
  if (dashboard) return calendar;
  return (
    <section aria-label={t("publishingCalendar")} className="simplepost-visual space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <CalendarDays size={18} /> {t("calendar")}
        </h2>
        {onSettings ? (
          <Button variant="ghost" size="icon" aria-label={t("manageSlots")} onClick={onSettings}>
            <Settings2 size={16} />
          </Button>
        ) : null}
      </div>
      {calendar}
    </section>
  );
}
