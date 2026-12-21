// DST-safe calendar and timezone helpers shared by the MCP schedule view and
// the posting-slot ("next slot") computation. Pure functions over IANA zones.

export type CalendarDate = {
  year: number;
  month: number;
  day: number;
};

export type ZonedParts = CalendarDate & {
  hour: number;
  minute: number;
};

export function validateTimeZone(timeZone: string): void {
  // Intl treats a missing timeZone as "the runtime default" and does not throw.
  if (typeof timeZone !== "string" || timeZone.length === 0) {
    throw new Error("Unsupported timezone");
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date());
  } catch {
    throw new Error(`Unsupported timezone: ${timeZone}`);
  }
}

export function parseCalendarDate(value: string): CalendarDate {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) throw new Error("date must use YYYY-MM-DD");
  const [, year, month, day] = match.map(Number);
  const candidate = new Date(Date.UTC(year, month - 1, day));
  if (candidate.getUTCFullYear() !== year || candidate.getUTCMonth() !== month - 1 || candidate.getUTCDate() !== day) {
    throw new Error("date must be a real calendar date");
  }
  return { year, month, day };
}

export function calendarDateToUtc(date: CalendarDate): Date {
  return new Date(Date.UTC(date.year, date.month - 1, date.day));
}

export function formatCalendarDate(date: CalendarDate): string {
  return `${String(date.year).padStart(4, "0")}-${String(date.month).padStart(2, "0")}-${String(date.day).padStart(
    2,
    "0",
  )}`;
}

export function addCalendarDays(date: CalendarDate, days: number): CalendarDate {
  const next = calendarDateToUtc(date);
  next.setUTCDate(next.getUTCDate() + days);
  return { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate() };
}

export function calendarDateForInstant(instant: Date, timeZone: string): CalendarDate {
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

export function zonedPartsForInstant(instant: Date, timeZone: string): ZonedParts {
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

export function zonedDateTimeToInstant(date: CalendarDate, time: string, timeZone: string): Date {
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

/** Minute-precision local wall-clock key ("2026-03-29T09:00") of an instant in a zone. */
export function localMinuteKey(instant: Date, timeZone: string): string {
  const parts = zonedPartsForInstant(instant, timeZone);
  return `${formatCalendarDate(parts)}T${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
}

export function enumerateDays(start: CalendarDate, end: CalendarDate): CalendarDate[] {
  const days: CalendarDate[] = [];
  for (let cursor = start; formatCalendarDate(cursor) < formatCalendarDate(end); cursor = addCalendarDays(cursor, 1)) {
    days.push(cursor);
  }
  return days;
}
