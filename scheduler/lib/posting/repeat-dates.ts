import { z } from "zod";

import {
  addCalendarDays,
  formatCalendarDate,
  zonedPartsForInstant,
  zonedDateTimeToInstant,
} from "@/lib/posting-slots/timezone";

export const repeatRuleSchema = z.object({
  unit: z.enum(["days", "weeks", "months"]),
  interval: z.int().min(1).max(365),
  count: z.int().min(1).nullable(),
  until: z.iso.date().optional(),
  timeZone: z
    .string()
    .max(100)
    .refine((zone) => {
      try {
        new Intl.DateTimeFormat("en", { timeZone: zone });
        return true;
      } catch {
        return false;
      }
    }),
  anchorDay: z.int().min(1).max(31),
});
export type StoredRepeatRule = z.infer<typeof repeatRuleSchema>;
export type RepeatRule = Omit<StoredRepeatRule, "timeZone" | "anchorDay">;

// Keep the original day even when February truncates a January 31 series.
export function nextRepeat(first: Date, rule: StoredRepeatRule) {
  const { unit, interval, timeZone, until, anchorDay, count } = rule;
  if (!until && count === 1) return null;
  const local = zonedPartsForInstant(first, timeZone);
  let date;
  if (unit === "months") {
    const last = new Date(Date.UTC(local.year, local.month + interval, 0));
    date = { year: last.getUTCFullYear(), month: last.getUTCMonth() + 1, day: Math.min(anchorDay, last.getUTCDate()) };
  } else date = addCalendarDays(local, interval * (unit === "weeks" ? 7 : 1));
  if (until && formatCalendarDate(date) > until) return null;
  const time = [local.hour, local.minute].map((n) => String(n).padStart(2, "0")).join(":");
  return zonedDateTimeToInstant(date, time, timeZone);
}
export function remainingRule(rule: StoredRepeatRule): StoredRepeatRule {
  return { ...rule, count: rule.until || rule.count === null ? null : rule.count - 1 };
}

// Small finite schedules keep their independently editable calendar entries.
// Longer schedules advance after publication instead of bulk inserting them.
export function repeatPlan(
  first: Date,
  rule: RepeatRule | null,
  previous?: StoredRepeatRule | null,
  timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone,
) {
  if (!rule) return { repeatRule: null };
  const saved = repeatRuleSchema.parse({
    ...rule,
    timeZone: previous?.timeZone ?? timeZone,
    anchorDay: previous?.anchorDay ?? zonedPartsForInstant(first, timeZone).day,
  });
  if (rule.until && rule.until < formatCalendarDate(zonedPartsForInstant(first, saved.timeZone)))
    throw new RangeError("Invalid dates.");
  const dates: string[] = [];
  let cursor = first;
  let current = saved;
  for (;;) {
    const next = nextRepeat(cursor, current);
    if (!next) break;
    if (dates.length === 51 || (!saved.until && saved.count === null) || previous) return { repeatRule: saved };
    dates.push(next.toISOString());
    cursor = next;
    current = remainingRule(current);
  }
  return dates.length > 0 ? { repeatDates: dates, repeatRule: null } : { repeatRule: null };
}
