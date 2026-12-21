"use client";

import { useState } from "react";

import { CalendarClock, Check, ChevronDown, Zap } from "lucide-react";

import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { UiCopy } from "@/components/ui-copy";
import { SectionLink as Link } from "@/components/visual/section-link";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { localDateTime } from "@/lib/posting/local-date-time";
import { slotOccurrenceKey } from "@/lib/posting-slots/occurrences";
import { cn } from "@/lib/utils";

import { ScheduleDateTimePicker } from "./schedule-date-time-picker";

export function SchedulePickerView({
  scheduledDate,
  scheduledTime,
  onScheduledDateChange,
  onScheduledTimeChange,
  onSelectSlot = () => {},
  timeZone,
  upcomingSlots = [],
  filledSlotKeys = new Set<string>(),
  slotsLoading = false,
  hasConfiguredSlots = false,
  settingsHref = "/workspaces/settings#posting-slots",
}: {
  scheduledDate: string;
  scheduledTime: string;
  onScheduledDateChange: (value: string) => void;
  onScheduledTimeChange: (value: string) => void;
  onSelectSlot?: (key: string) => void;
  timeZone?: string;
  upcomingSlots?: Date[];
  filledSlotKeys?: ReadonlySet<string>;
  slotsLoading?: boolean;
  hasConfiguredSlots?: boolean;
  settingsHref?: string;
}) {
  const { copy, locale } = useUiCopy();
  const [listOpen, setListOpen] = useState(false);
  const occurrenceKey = (date: Date) => (timeZone ? localDateTime(date, timeZone) : slotOccurrenceKey(date));
  const nextOpenSlot = upcomingSlots.find((occurrence) => !filledSlotKeys.has(occurrenceKey(occurrence)));
  const selectedKey = scheduledDate && scheduledTime ? `${scheduledDate}T${scheduledTime}` : null;

  const selectSlot = (occurrence: Date) => {
    onSelectSlot(occurrenceKey(occurrence));
  };

  const showSlotUi = upcomingSlots.length > 0;
  // Slots exist but every weekday is unchecked: point at Settings instead of
  // silently hiding the slot UI.
  const showInactiveSlotsHint = !slotsLoading && hasConfiguredSlots && !showSlotUi;

  return (
    <div className="space-y-3">
      <Label className="text-sm font-medium">{copy("Schedule")}</Label>

      {showInactiveSlotsHint ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm">
          <span className="flex items-center gap-2 text-muted-foreground">
            <UiCopy
              source="<part1></part1>No active posting slots"
              components={{ part1: <CalendarClock className="h-4 w-4 text-primary" /> }}
            />
          </span>
          <Link
            href={settingsHref}
            className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground">
            {copy("Enable days in Settings")}{" "}
          </Link>
        </div>
      ) : null}

      {showSlotUi ? (
        <>
          <div className="flex items-stretch gap-2">
            <button
              type="button"
              disabled={!nextOpenSlot}
              data-active={Boolean(nextOpenSlot && selectedKey === occurrenceKey(nextOpenSlot))}
              onClick={() => nextOpenSlot && selectSlot(nextOpenSlot)}
              className="group flex min-h-12 flex-1 items-center gap-3 rounded-lg border border-border bg-card px-3 py-2 text-start transition-colors hover:border-primary/30 hover:bg-primary/5 disabled:pointer-events-none disabled:opacity-60 data-[active=true]:border-primary/40 data-[active=true]:bg-primary/10">
              <Zap className="h-4 w-4 shrink-0 text-primary" />
              <span className="flex min-w-0 flex-col">
                <span className="text-sm font-medium text-foreground group-data-[active=true]:text-primary">
                  {nextOpenSlot ? copy("Schedule for next slot") : copy("All upcoming slots are filled")}
                </span>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {nextOpenSlot
                    ? new Intl.DateTimeFormat(locale, {
                        timeZone,
                        weekday: "short",
                        month: "short",
                        day: "numeric",
                        hour: "numeric",
                        minute: "2-digit",
                      }).format(nextOpenSlot)
                    : copy("Pick a custom time below or free up a slot.")}
                </span>
              </span>
              {nextOpenSlot && selectedKey === occurrenceKey(nextOpenSlot) ? (
                <Check className="ml-auto h-4 w-4 shrink-0 text-primary" />
              ) : null}
            </button>

            <Popover open={listOpen} onOpenChange={setListOpen}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  aria-label={copy("Choose a posting slot")}
                  className="flex min-h-12 items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-sm text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground">
                  <CalendarClock className="h-4 w-4" />
                  <span className="hidden sm:inline">{copy("All slots")}</span>
                  <ChevronDown className="h-3.5 w-3.5" />
                </button>
              </PopoverTrigger>
              <PopoverContent align="end" sideOffset={6} className="max-h-72 w-64 overflow-y-auto p-1">
                {upcomingSlots.map((occurrence) => {
                  const key = occurrenceKey(occurrence);
                  const isFilled = filledSlotKeys.has(key);
                  const isActive = selectedKey === key;

                  return (
                    <button
                      key={key}
                      type="button"
                      disabled={isFilled}
                      aria-label={
                        isFilled
                          ? copy("{{date}}, booked", {
                              date: new Intl.DateTimeFormat(locale, {
                                dateStyle: "full",
                                timeStyle: "short",
                                timeZone,
                              }).format(occurrence),
                            })
                          : new Intl.DateTimeFormat(locale, { dateStyle: "full", timeStyle: "short", timeZone }).format(
                              occurrence,
                            )
                      }
                      onClick={() => {
                        selectSlot(occurrence);
                        setListOpen(false);
                      }}
                      className={cn(
                        "flex w-full items-center justify-between gap-2 rounded-md px-3 py-2 text-sm outline-none transition-colors focus-visible:bg-secondary disabled:pointer-events-none",
                        isFilled
                          ? "bg-secondary/40 text-muted-foreground opacity-55"
                          : isActive
                            ? "bg-primary/15 font-medium text-primary"
                            : "text-foreground hover:bg-secondary",
                      )}>
                      <span className={cn("tabular-nums", isFilled && "line-through")}>
                        {new Intl.DateTimeFormat(locale, {
                          timeZone,
                          weekday: "short",
                          month: "short",
                          day: "numeric",
                          hour: "numeric",
                          minute: "2-digit",
                        }).format(occurrence)}
                      </span>
                      {isFilled ? (
                        <span className="shrink-0 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                          {copy("Booked")}{" "}
                        </span>
                      ) : isActive ? (
                        <Check className="h-3.5 w-3.5 shrink-0" />
                      ) : null}
                    </button>
                  );
                })}
              </PopoverContent>
            </Popover>
          </div>

          <div className="flex items-center gap-3">
            <span className="h-px flex-1 bg-border" />
            <span className="text-xs text-muted-foreground">{copy("or pick a custom time")}</span>
            <span className="h-px flex-1 bg-border" />
          </div>
        </>
      ) : null}

      <ScheduleDateTimePicker
        hideLabel
        timeZone={timeZone}
        scheduledDate={scheduledDate}
        scheduledTime={scheduledTime}
        onScheduledDateChange={onScheduledDateChange}
        onScheduledTimeChange={onScheduledTimeChange}
      />

      {!slotsLoading && !hasConfiguredSlots ? (
        <p className="text-xs text-muted-foreground">
          <UiCopy
            source="Tip: set up posting slots in  <part1>Settings </part1> to schedule recurring times with one click."
            components={{
              part1: <Link href={settingsHref} className="underline underline-offset-2 hover:text-foreground" />,
            }}
          />
        </p>
      ) : null}
    </div>
  );
}
