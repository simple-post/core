import { useScheduleCalendarState } from "@/components/schedule-calendar-context";
import { ScheduleCalendarView, type CalendarPostData, type DayEntry } from "@/components/visual/schedule-calendar";
import { buildCalendarEntries, type SlotMarkerSet } from "@/lib/calendar-entries";
import { addDays, addMonths, dayKey, getCalendarRange, getPeriodLabel } from "@/lib/calendar-range";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { parseSlotOccurrenceKey } from "@/lib/posting-slots/occurrences";
import { cn } from "@/lib/utils";

import { workspacePostStatus, deliveryStatus, type Workspace } from "./types";

export function PlannerCalendar({
  workspace,
  open,
  create,
  slots,
}: {
  workspace: Workspace;
  open: (id: string) => void;
  create?: (day: Date, slot?: { accountIds?: string[]; platforms?: string[] }) => void;
  /** Open-slot markers for this workspace (BIGBANG). Omit for no markers. */
  slots?: SlotMarkerSet;
}) {
  const { copy, locale } = useUiCopy();
  const { view, setView, anchorDate: anchor, setAnchorDate: setAnchor } = useScheduleCalendarState();
  const now = new Date();
  const range = getCalendarRange(view, anchor);
  const items: { key: string; time: Date; post: CalendarPostData }[] = [];
  for (const post of workspace.posts) {
    if (!post.plannedAt) continue;
    const time = new Date(post.plannedAt);
    if (time < range.fetchStart || time >= range.fetchEnd) continue;
    const status = deliveryStatus(post);
    if (status === "canceled") continue;
    const label = workspacePostStatus(workspace, post, post, copy).label;
    items.push({
      key: post.id,
      time,
      post: {
        id: post.id,
        message: post.title,
        status,
        accountIds: post.variants.flatMap((v) => (v.accountId ? [v.accountId] : [])),
        platforms: post.variants.map((v) => v.platform),
        details: <span className="block truncate text-xs font-medium text-foreground">{label}</span>,
      },
    });
  }
  for (const marker of workspace.threadsScheduleMarkers ?? []) {
    const time = new Date(marker.scheduledFor);
    if (time < range.fetchStart || time >= range.fetchEnd) continue;
    items.push({
      key: marker.id,
      time,
      post: {
        id: marker.id,
        message: marker.message,
        status: "external",
        threadsSchedule: { handle: marker.handle, url: marker.threadsUrl },
      },
    });
  }

  let entries: Map<string, DayEntry[]>;
  if (slots) {
    // BIGBANG: this workspace's slots are open-slot markers that planned posts
    // fill by minute (and by platform for platform-specific slots).
    entries = buildCalendarEntries({
      instances: items.map(({ time, post }) => ({ time, post })),
      markers: slots,
      rangeStart: range.fetchStart,
      rangeEnd: range.fetchEnd,
    });
  } else {
    entries = new Map<string, DayEntry[]>();
    for (const { key, time, post } of items) {
      const dayEntries = entries.get(dayKey(time)) ?? [];
      dayEntries.push({ key, time, isSlot: false, posts: [post] });
      entries.set(dayKey(time), dayEntries);
    }
    for (const day of entries.values()) day.sort((a, b) => a.time.getTime() - b.time.getTime());
  }
  return (
    <section aria-label={copy("Editorial calendar")}>
      <ScheduleCalendarView
        view={view}
        periodLabel={getPeriodLabel(view, range, locale)}
        range={range}
        anchorDate={anchor}
        now={now}
        entriesByDay={entries}
        setView={setView}
        setAnchorDate={setAnchor}
        move={(direction) =>
          setAnchor(
            view === "month" ? addMonths(anchor, direction) : addDays(anchor, direction * (view === "week" ? 7 : 1)),
          )
        }
        onToday={() => setAnchor(new Date())}
        allowCreate={!!create}
        renderAction={({ target, className, ...props }) => (
          <button
            {...props}
            type="button"
            className={cn(className, target.kind === "post" && "w-full text-start")}
            onClick={() => {
              switch (target.kind) {
                case "post": {
                  open(target.id);
                  break;
                }
                case "create": {
                  create?.(target.day ?? anchor);
                  break;
                }
                case "slot": {
                  {
                    create?.(parseSlotOccurrenceKey(target.id) ?? anchor, target);
                    // No default
                  }
                  break;
                }
              }
            }}
          />
        )}
      />
    </section>
  );
}
