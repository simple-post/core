"use client";

import { forwardRef, useEffect, useId, useMemo, useRef, useState } from "react";
import type { ComponentPropsWithoutRef } from "react";

import { format } from "date-fns";
import { CalendarIcon, ChevronDown } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from "@/components/ui/drawer";
import { Label } from "@/components/ui/label";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useIsMobile } from "@/components/ui/use-mobile";
import type { SourceCopy } from "@/lib/i18n/source-copy";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { localDateTime } from "@/lib/posting/local-date-time";
import { cn } from "@/lib/utils";

interface ScheduleDateTimePickerProps {
  scheduledDate: string;
  scheduledTime: string;
  onScheduledDateChange: (value: string) => void;
  onScheduledTimeChange: (value: string) => void;
  className?: string;
  /** Hide the built-in "Schedule" label when a parent (e.g. SchedulePicker) renders its own. */
  hideLabel?: boolean;
  timeZone?: string;
}

interface DateTimeFieldProps {
  value: string;
  onChange: (value: string) => void;
  label?: string;
  className?: string;
  timeZone?: string;
  triggerClassName?: string;
  clearable?: boolean;
  allowPast?: boolean;
}

interface SchedulePickerContentProps {
  scheduledDate: string;
  scheduledTime: string;
  now: Date;
  allowPast: boolean;
  onChange: (value: string) => void;
  onClose: () => void;
  mobile: boolean;
}

// "HH:mm" values at 30-minute steps for the time dropdown (00:00 … 23:30).
const TIME_OPTIONS = Array.from({ length: 48 }, (_, index) => {
  const totalMinutes = index * 30;
  return `${String(Math.floor(totalMinutes / 60)).padStart(2, "0")}:${String(totalMinutes % 60).padStart(2, "0")}`;
});

function ScheduleDateTimePicker({
  scheduledDate,
  scheduledTime,
  onScheduledDateChange,
  onScheduledTimeChange,
  className,
  hideLabel,
  timeZone,
}: ScheduleDateTimePickerProps) {
  const { copy } = useUiCopy();
  return (
    <DateTimeField
      value={scheduledDate || scheduledTime ? scheduledDate + "T" + scheduledTime : ""}
      onChange={(value) => {
        const [date, time] = value.split("T");
        if (date !== scheduledDate) onScheduledDateChange(date);
        if (time !== scheduledTime) onScheduledTimeChange(time);
      }}
      label={hideLabel ? undefined : copy("Schedule")}
      timeZone={timeZone}
      className={className}
    />
  );
}

// A field stores a wall-clock value. Commit both parts together so selecting a
// preset never combines the new date with an old time in a parent form.
export function DateTimeField({
  value,
  onChange,
  label,
  className,
  timeZone,
  triggerClassName,
  clearable = false,
  allowPast = false,
}: DateTimeFieldProps) {
  const [scheduledDate = "", scheduledTime = ""] = value.split("T");
  const { copy, locale } = useUiCopy();
  const labelId = useId();
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const [instant, setInstant] = useState(() => new Date());
  // The picker compares wall times. Project the clock into the same zone as its inputs.
  const now = useMemo(() => (timeZone ? new Date(localDateTime(instant, timeZone)) : instant), [instant, timeZone]);

  useEffect(() => {
    if (!open) return;
    const interval = window.setInterval(() => setInstant(new Date()), 30_000);
    return () => window.clearInterval(interval);
  }, [open]);

  useEffect(() => {
    if (!value && !clearable) {
      const initial = getDefaultDateTime(now);
      onChange(formatDateValue(initial) + "T" + formatTimeValue(initial));
    }
  }, [now, onChange, value, clearable]);

  const selectedDateTime = useMemo(
    () => combineDateAndTime(scheduledDate, scheduledTime),
    [scheduledDate, scheduledTime],
  );
  const timeZoneLabel = timeZone ?? getTimeZoneLabel(copy);

  const isPastSelection = !allowPast && selectedDateTime ? selectedDateTime <= now : false;
  const skipped = !timeZone && !!selectedDateTime && formatTimeValue(selectedDateTime) !== scheduledTime;
  const triggerLabel = skipped
    ? scheduledDate + " · " + scheduledTime
    : getTriggerLabel(scheduledDate, scheduledTime, selectedDateTime, locale, copy);

  const changeOpen = (next: boolean) => {
    if (next) setInstant(new Date());
    setOpen(next);
  };
  const trigger = (
    <ScheduleTrigger
      className={triggerClassName}
      data-schedule-picker={!label || undefined}
      aria-label={label ? label + " · " + triggerLabel : undefined}
      label={triggerLabel}
      timeZoneLabel={timeZoneLabel}
      isPastSelection={isPastSelection || skipped}
    />
  );
  const content = (
    <SchedulePickerContent
      mobile={isMobile}
      now={now}
      scheduledDate={scheduledDate}
      scheduledTime={scheduledTime}
      onChange={onChange}
      allowPast={allowPast}
      onClose={() => setOpen(false)}
    />
  );

  return (
    <div className={cn("space-y-3", className)}>
      {label && (
        <Label id={labelId} className="text-sm font-medium">
          {label}
        </Label>
      )}

      {skipped && (
        <p role="alert" className="text-xs text-destructive">
          {copy("This local time does not exist because the clocks change. Choose another time.")}
        </p>
      )}
      <div className="flex min-w-0 items-center gap-1">
        {isMobile ? (
          <Drawer open={open} onOpenChange={changeOpen}>
            <DrawerTrigger asChild>{trigger}</DrawerTrigger>
            <DrawerContent aria-labelledby={label ? labelId : undefined}>
              <DrawerHeader className="text-start">
                <DrawerTitle>{label ?? copy("Schedule")}</DrawerTitle>
                <DrawerDescription>
                  {selectedDateTime && !skipped && !isPastSelection
                    ? `${new Intl.DateTimeFormat(locale, { dateStyle: "full", timeStyle: "short" }).format(selectedDateTime)} · ${timeZoneLabel}`
                    : copy("Pick a publishing date and time.")}
                </DrawerDescription>
              </DrawerHeader>
              {content}
            </DrawerContent>
          </Drawer>
        ) : (
          <Popover open={open} onOpenChange={changeOpen}>
            <PopoverTrigger asChild>{trigger}</PopoverTrigger>
            <PopoverContent
              className="w-[min(calc(100vw-2rem),34rem)] max-h-[var(--radix-popover-content-available-height)] overflow-y-auto p-0"
              align="start">
              {content}
            </PopoverContent>
          </Popover>
        )}
        {clearable && value && (
          <Button type="button" variant="ghost" size="sm" onClick={() => onChange("")}>
            {copy("Clear")}
          </Button>
        )}
      </div>
    </div>
  );
}

interface ScheduleTriggerProps extends ComponentPropsWithoutRef<typeof Button> {
  label: string;
  timeZoneLabel: string;
  isPastSelection: boolean;
}

const ScheduleTrigger = forwardRef<HTMLButtonElement, ScheduleTriggerProps>(function ScheduleTrigger(
  { label, timeZoneLabel, isPastSelection, className, ...props },
  ref,
) {
  return (
    <Button
      ref={ref}
      type="button"
      variant="outline"
      aria-invalid={isPastSelection}
      className={cn(
        "h-auto min-h-12 min-w-0 w-full justify-start gap-3 text-start font-normal",
        isPastSelection && "border-destructive/50 text-destructive",
        className,
      )}
      {...props}>
      <CalendarIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
      <span className="flex min-w-0 flex-col items-start">
        <span className="max-w-full truncate">{label}</span>
        <span className="text-xs text-muted-foreground">{timeZoneLabel}</span>
      </span>
    </Button>
  );
});

function SchedulePickerContent({
  now,
  scheduledDate,
  scheduledTime,
  onChange,
  allowPast,
  onClose,
  mobile,
}: SchedulePickerContentProps) {
  const { copy, locale } = useUiCopy();
  const selectedDate = parseDateValue(scheduledDate);
  const presets = useMemo(
    () =>
      getPresetOptions(now, copy).filter(
        (option, index, list) =>
          list.findIndex((other) => other.dateTime.getTime() === option.dateTime.getTime()) === index,
      ),
    [now, copy],
  );

  const [timeOpen, setTimeOpen] = useState(false);
  const activeTimeRef = useRef<HTMLButtonElement>(null);

  const [typedTime, setTypedTime] = useState<string | null>(null);
  const timeText = editableTime(scheduledTime, locale);
  const [month, setMonth] = useState(selectedDate ?? now);
  const [typedDate, setTypedDate] = useState<string | null>(null);
  const [timeError, setTimeError] = useState("");
  const [error, setError] = useState("");
  const commit = (date: string, time: string) => {
    setTypedDate(null);
    setTypedTime(null);
    setTimeError("");
    setError("");
    onChange(date + "T" + time);
  };
  const handleDateSelect = (date: Date | undefined) => {
    if (!date) return;
    const day = formatDateValue(date);
    const keep = scheduledTime && (allowPast || !isPastDateTime(day, scheduledTime, now));
    setMonth(date);
    commit(day, keep ? scheduledTime : formatTimeValue(getRecommendedDateTimeForDate(date, now)));
  };
  const commitDate = (input: string | null) => {
    if (input === null) return;
    const parsed = parseDateValue(input.trim());
    if (!parsed || (!allowPast && !dateHasAvailableTime(parsed, now))) {
      setError(
        parsed
          ? copy("Scheduled time must be in the future. Please choose a later date and time.")
          : copy("Choose a valid date and time."),
      );
      return;
    }
    handleDateSelect(parsed);
  };
  const commitTime = (time: string) => {
    const day = scheduledDate || getDateValueForTime(time, now);
    if (!allowPast && isPastDateTime(day, time, now)) {
      setTimeError(copy("Scheduled time must be in the future. Please choose a later date and time."));
      return;
    }
    setTypedTime(null);
    if (!scheduledDate || day !== scheduledDate) setMonth(parseDateValue(day) ?? now);
    setTimeError("");
    onChange(day + "T" + time);
  };

  const done = (
    <Button
      type="button"
      disabled={
        !!error ||
        !!timeError ||
        typedDate !== null ||
        !scheduledDate ||
        !scheduledTime ||
        (!allowPast && isPastDateTime(scheduledDate, scheduledTime, now))
      }
      onClick={onClose}>
      {copy("Done")}
    </Button>
  );
  const fields = (
    <div className="flex flex-col sm:flex-row">
      <div className="flex flex-col items-center gap-3 border-b border-border p-3 sm:border-b-0 sm:border-e">
        <input
          type="text"
          dir="ltr"
          aria-label={copy("Pick date and time")}
          placeholder="YYYY-MM-DD"
          className="w-full rounded-lg border bg-input/60 px-3 py-2 text-base tabular-nums"
          value={typedDate ?? scheduledDate}
          aria-invalid={!!error}
          onChange={(event) => {
            const text = event.target.value;
            setTypedDate(text);
            setError("");
            if (text.length === 10) commitDate(text);
          }}
          onBlur={() => commitDate(typedDate)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commitDate(typedDate);
            }
            if (event.key === "Escape" && typedDate !== null) {
              event.preventDefault();
              event.stopPropagation();
              setTypedDate(null);
              setError("");
            }
          }}
        />
        {error && (
          <p role="alert" className="max-w-56 text-xs text-destructive">
            {error}
          </p>
        )}
        <Calendar
          weekStartsOn={1}
          month={month}
          onMonthChange={setMonth}
          mode="single"
          selected={selectedDate}
          onSelect={handleDateSelect}
          disabled={(date) => !allowPast && !dateHasAvailableTime(date, now)}
          className="p-0"
        />
      </div>

      <div className="flex w-full flex-col gap-5 p-4 sm:w-64">
        <section className="space-y-1.5">
          <p className="px-1 text-xs font-medium tracking-wide text-muted-foreground">{copy("Quick picks")}</p>
          <div className="space-y-0.5">
            {presets.map((preset) => {
              const isActive =
                formatDateValue(preset.dateTime) === scheduledDate &&
                formatTimeValue(preset.dateTime) === scheduledTime;

              return (
                <button
                  key={preset.id}
                  type="button"
                  data-active={isActive}
                  onClick={() => {
                    commit(formatDateValue(preset.dateTime), formatTimeValue(preset.dateTime));
                    onClose();
                  }}
                  className="group flex w-full flex-col items-start gap-0.5 rounded-lg border border-transparent px-3 py-2 text-start transition-colors hover:bg-secondary data-[active=true]:border-primary/30 data-[active=true]:bg-primary/10">
                  <span className="text-sm font-medium text-foreground group-data-[active=true]:text-primary">
                    {preset.label}
                  </span>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {new Intl.DateTimeFormat(locale, {
                      weekday: "short",
                      month: "short",
                      day: "numeric",
                      hour: "numeric",
                      minute: "2-digit",
                    }).format(preset.dateTime)}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        <section className="space-y-2">
          <p className="px-1 text-xs font-medium tracking-wide text-muted-foreground">{copy("Time")}</p>
          <Popover open={timeOpen} onOpenChange={setTimeOpen}>
            <PopoverAnchor asChild>
              <div className="flex w-44 items-center rounded-lg border border-border bg-input/60 pe-1.5 transition-colors focus-within:border-primary/40 focus-within:ring-[3px] focus-within:ring-primary/20">
                <input
                  type="text"
                  dir="ltr"
                  inputMode={timeText === scheduledTime ? "numeric" : "text"}
                  placeholder="HH:mm"
                  aria-label={copy("Time")}
                  aria-invalid={!!timeError}
                  value={typedTime ?? timeText}
                  onMouseDown={(event) => {
                    if (event.button !== 0) return;
                    event.preventDefault();
                    event.currentTarget.focus();
                    event.currentTarget.select();
                  }}
                  onFocus={(event) => event.currentTarget.select()}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      event.currentTarget.blur();
                      return;
                    }
                    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                    event.preventDefault();
                    const current = parseTimeValue(scheduledTime);
                    if (!current) return;
                    const { selectionStart, value: text } = event.currentTarget;
                    const step = (selectionStart ?? 5) <= text.indexOf(":") ? 60 : 1;
                    const minutes =
                      (current.hour24 * 60 + current.minute + (event.key === "ArrowUp" ? step : -step) + 1440) % 1440;
                    commitTime(
                      String(Math.floor(minutes / 60)).padStart(2, "0") + ":" + String(minutes % 60).padStart(2, "0"),
                    );
                  }}
                  onChange={(event) => {
                    const text = event.target.value;
                    setTypedTime(text);
                    setTimeError("");
                    const time = normalizeTypedTime(text);
                    // "5:30" may still become "5:30 PM", so it waits for the end of typing. "17:30" is clear.
                    const open = timeText !== scheduledTime && /^(0?[1-9]|1[0-2]):?\d{2}$/.test(text.trim());
                    if (time && !open) commitTime(time);
                  }}
                  onBlur={() => {
                    if (typedTime === null) return;
                    const time = normalizeTypedTime(typedTime, true);
                    setTypedTime(null);
                    if (time) commitTime(time);
                    else setTimeError(copy("Choose a valid date and time."));
                  }}
                  className="w-full min-w-0 flex-1 bg-transparent px-3 py-2 text-base font-medium tabular-nums text-foreground outline-none"
                />
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    aria-label={copy("Choose a time")}
                    className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground">
                    <ChevronDown className="size-4" />
                  </button>
                </PopoverTrigger>
              </div>
            </PopoverAnchor>
            <PopoverContent
              align="start"
              sideOffset={6}
              onOpenAutoFocus={(event) => {
                event.preventDefault();
                activeTimeRef.current?.focus();
              }}
              className="max-h-60 w-[var(--radix-popper-anchor-width)] overflow-y-auto p-1">
              {TIME_OPTIONS.map((value) => {
                const disabled = !allowPast && isPastDateTime(scheduledDate, value, now);
                const isActive = value === scheduledTime;

                return (
                  <button
                    key={value}
                    ref={isActive ? activeTimeRef : undefined}
                    type="button"
                    disabled={disabled}
                    onClick={() => {
                      commitTime(value);
                      setTimeOpen(false);
                    }}
                    className={cn(
                      "flex w-full items-center rounded-md px-3 py-1.5 text-sm tabular-nums outline-none transition-colors focus-visible:bg-secondary disabled:pointer-events-none disabled:opacity-40",
                      isActive ? "bg-primary/15 font-medium text-primary" : "text-foreground hover:bg-secondary",
                    )}>
                    {formatTimeLabel(value, locale)}
                  </button>
                );
              })}
            </PopoverContent>
          </Popover>
          {timeError && (
            <p role="alert" className="text-xs text-destructive">
              {timeError}
            </p>
          )}
        </section>
        {!mobile && done}
      </div>
    </div>
  );
  return mobile ? (
    <>
      <div className="overflow-y-auto px-4 pb-2">{fields}</div>
      <DrawerFooter>{done}</DrawerFooter>
    </>
  ) : (
    fields
  );
}

// Let people finish all four digits before committing. Native segmented
// time fields interpret the same keystrokes differently across engines.
function normalizeTypedTime(text: string, finishing = false) {
  const value = text.trim();
  if (!finishing && /^\d{3}$/.test(value)) return;
  const match = /^(\d{1,2}):?(\d{2})(?:\s*([ap])\.?m\.?)?$/i.exec(value);
  if (!match) return;
  let hour = Number(match[1]);
  if (match[3]) {
    if (hour < 1 || hour > 12) return;
    hour = (hour % 12) + (match[3].toLowerCase() === "p" ? 12 : 0);
  }
  const normalized = String(hour).padStart(2, "0") + ":" + match[2];
  return parseTimeValue(normalized) ? normalized : undefined;
}

function parseDateValue(value: string): Date | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;

  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime()) || formatDateValue(date) !== value ? undefined : date;
}

function parseTimeValue(value: string) {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return undefined;

  const hour24 = Number(match[1]);
  const minute = Number(match[2]);
  if (hour24 > 23 || minute > 59) return undefined;

  return { hour24, minute };
}

function combineDateAndTime(dateValue: string, timeValue: string): Date | undefined {
  const date = parseDateValue(dateValue);
  const time = parseTimeValue(timeValue);
  if (!date || !time) return undefined;

  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), time.hour24, time.minute);
}

function formatDateValue(date: Date): string {
  return format(date, "yyyy-MM-dd");
}

function formatTimeValue(date: Date): string {
  return format(date, "HH:mm");
}

function formatTimeLabel(timeValue: string, locale: string): string {
  const dateTime = combineDateAndTime("2000-01-01", timeValue);
  return dateTime ? new Intl.DateTimeFormat(locale, { timeStyle: "short" }).format(dateTime) : timeValue;
}

/** The time as people write it here. Only AM/PM can be typed back, so other clock styles stay HH:mm. */
function editableTime(timeValue: string, locale: string): string {
  const label = formatTimeLabel(timeValue, locale);
  return /^\d{1,2}:\d{2}\s*[ap]m$/i.test(label) ? label.replaceAll(/\s+/g, " ") : timeValue;
}

function getTriggerLabel(
  dateValue: string,
  timeValue: string,
  dateTime: Date | undefined,
  locale: string,
  copy: SourceCopy,
): string {
  if (dateTime)
    return new Intl.DateTimeFormat(locale, {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(dateTime);

  const date = parseDateValue(dateValue);
  if (date)
    return copy("{{date}} — pick time", {
      date: new Intl.DateTimeFormat(locale, { weekday: "short", month: "short", day: "numeric" }).format(date),
    });

  const time = parseTimeValue(timeValue);
  if (time) return copy("Pick date at {{time}}", { time: formatTimeLabel(timeValue, locale) });

  return copy("Pick date and time");
}

function getTimeZoneLabel(copy: SourceCopy): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || copy("Local time");
}

function startOfCalendarDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function isSameCalendarDay(left: Date, right: Date): boolean {
  return startOfCalendarDay(left).getTime() === startOfCalendarDay(right).getTime();
}

function isBeforeToday(date: Date, now: Date): boolean {
  return startOfCalendarDay(date) < startOfCalendarDay(now);
}

function dateHasAvailableTime(date: Date, now: Date): boolean {
  if (isBeforeToday(date, now)) return false;
  if (!isSameCalendarDay(date, now)) return true;

  const lastSelectableTime = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 55);
  return lastSelectableTime > now;
}

function isPastDateTime(dateValue: string, timeValue: string, now: Date): boolean {
  const dateTime = combineDateAndTime(dateValue, timeValue);
  return dateTime ? dateTime <= now : false;
}

function roundUpToMinutes(date: Date, intervalMinutes: number): Date {
  const rounded = new Date(date);
  const minutes = rounded.getMinutes();
  const remainder = minutes % intervalMinutes;

  rounded.setSeconds(0, 0);
  if (remainder !== 0 || date.getSeconds() !== 0 || date.getMilliseconds() !== 0) {
    rounded.setMinutes(minutes + (intervalMinutes - remainder));
  }

  return rounded;
}

function addCalendarDays(date: Date, days: number): Date {
  const nextDate = new Date(date);
  nextDate.setDate(nextDate.getDate() + days);
  return nextDate;
}

function atTime(date: Date, hour: number, minute = 0): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour, minute);
}

function getRecommendedDateTime(now: Date): Date {
  return roundUpToMinutes(new Date(now.getTime() + 60 * 60 * 1000), 15);
}

function getDefaultDateTime(now: Date): Date {
  return roundUpToMinutes(new Date(now.getTime() + 2 * 60 * 60 * 1000), 15);
}

function getRecommendedDateTimeForDate(date: Date, now: Date): Date {
  if (!isSameCalendarDay(date, now)) {
    return atTime(date, 9);
  }

  const nextTime = roundUpToMinutes(new Date(now.getTime() + 60 * 1000), 5);
  return isSameCalendarDay(nextTime, now) ? nextTime : getRecommendedDateTime(now);
}

function getDateValueForTime(timeValue: string, now: Date): string {
  const todayValue = formatDateValue(now);
  return isPastDateTime(todayValue, timeValue, now) ? formatDateValue(addCalendarDays(now, 1)) : todayValue;
}

function getPresetOptions(now: Date, copy: SourceCopy): Array<{ id: string; label: string; dateTime: Date }> {
  const inOneHour = roundUpToMinutes(new Date(now.getTime() + 60 * 60 * 1000), 5);
  const todayEvening = atTime(now, 18);
  const evening = todayEvening > now ? todayEvening : atTime(addCalendarDays(now, 1), 18);
  const tomorrowMorning = atTime(addCalendarDays(now, 1), 9);
  const nextWeekday = getNextWeekdayMorning(now);

  return [
    { id: "one-hour", label: copy("In 1 hour"), dateTime: inOneHour },
    {
      id: "evening",
      label: isSameCalendarDay(evening, now) ? copy("Tonight") : copy("Tomorrow evening"),
      dateTime: evening,
    },
    { id: "tomorrow", label: copy("Tomorrow morning"), dateTime: tomorrowMorning },
    { id: "weekday", label: copy("Next weekday"), dateTime: nextWeekday },
  ];
}

function getNextWeekdayMorning(now: Date): Date {
  let date = addCalendarDays(now, 1);

  while (date.getDay() === 0 || date.getDay() === 6) {
    date = addCalendarDays(date, 1);
  }

  return atTime(date, 9);
}

export function PublicationTimeField({
  value,
  onChange,
}: {
  value?: string;
  onChange: (instant: string | undefined) => void;
}) {
  const { copy } = useUiCopy();
  return (
    <DateTimeField
      label={copy("Schedule Publication (optional)")}
      clearable
      value={value ? format(new Date(value), "yyyy-MM-dd'T'HH:mm") : ""}
      onChange={(next) => onChange(next ? new Date(next).toISOString() : undefined)}
    />
  );
}

export { ScheduleDateTimePicker };
