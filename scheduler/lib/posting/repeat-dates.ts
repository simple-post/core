import { addDays, addMonths, format } from "date-fns";

export type RepeatRule = {
  unit: "days" | "weeks" | "months";
  interval: number;
  count: number;
  until?: string;
};

// Always calculate from the first local date: Jan 31 -> Feb 28 -> Mar 31.
// The browser resolves each wall time separately across DST changes.
export function repeatDates(first: Date, rule: RepeatRule | null): string[] | undefined {
  if (!rule) return undefined;
  const { unit, interval, count, until } = rule;
  if (
    !Number.isInteger(interval) ||
    interval < 1 ||
    interval > 52 ||
    (until === undefined && (!Number.isInteger(count) || count < 2 || count > 52))
  )
    return [];
  const dates: string[] = [];
  for (let i = 1; i < (until === undefined ? count : 53); i++) {
    const n = interval * i;
    const next = unit === "months" ? addMonths(first, n) : addDays(first, n * (unit === "weeks" ? 7 : 1));
    if (until !== undefined && format(next, "yyyy-MM-dd") > until) break;
    if (next.getHours() !== first.getHours() || next.getMinutes() !== first.getMinutes() || i === 52) return [];
    dates.push(next.toISOString());
  }
  return dates;
}
