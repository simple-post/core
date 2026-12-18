"use client";

import { useState } from "react";

import { useFeatures } from "@/hooks/use-features";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { repeatDates, type RepeatRule } from "@/lib/posting/repeat-dates";
import { parseLocalScheduledDateTime } from "@/lib/validations/scheduled-time";

export function useRepeatSchedule() {
  const enabled = useFeatures().hasFeature("BIGBANG");
  const [rule, setRule] = useState<RepeatRule | null>(null);
  const { copy } = useUiCopy();
  return {
    picker: (date: string, time: string) =>
      enabled ? <RepeatPicker first={parseLocalScheduledDateTime(date, time)} rule={rule} change={setRule} /> : null,
    dates: (first: Date) => {
      const dates = repeatDates(first, enabled ? rule : null);
      if (dates && dates.length === 0) throw new Error(copy("Choose 2–52 posts and a valid time for every date."));
      return dates;
    },
    reset: () => setRule(null),
  };
}

function RepeatPicker({
  first,
  rule,
  change,
}: {
  first: Date | null;
  rule: RepeatRule | null;
  change: (rule: RepeatRule | null) => void;
}) {
  const { copy, locale } = useUiCopy();
  const dates = first && repeatDates(first, rule);
  const style = "rounded-md border bg-background px-2 py-1.5 text-sm";
  const preset = rule
    ? rule.unit === "weeks" && rule.interval === 1
      ? "weekly"
      : rule.unit === "months" && rule.interval === 1
        ? "monthly"
        : rule.unit === "months" && rule.interval === 3
          ? "quarterly"
          : "custom"
    : "none";
  return (
    <div className="space-y-2 py-2 text-sm">
      <label className="flex items-center gap-3">
        {copy("Repeat")}
        <select
          className={style}
          value={preset}
          onChange={(e) => {
            const value = e.target.value;
            change(
              value === "none"
                ? null
                : {
                    count: rule?.count ?? 4,
                    until: rule?.until,
                    unit: value === "weekly" || value === "custom" ? "weeks" : "months",
                    interval: value === "quarterly" ? 3 : value === "custom" ? 2 : 1,
                  },
            );
          }}>
          <option value="none">{copy("Does not repeat")}</option>
          <option value="weekly">{copy("Weekly")}</option>
          <option value="monthly">{copy("Monthly")}</option>
          <option value="quarterly">{copy("Every 3 months")}</option>
          <option value="custom">{copy("Custom")}</option>
        </select>
      </label>
      {rule && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <label>
              {copy("Every")}{" "}
              <input
                className={style + " w-16"}
                type="number"
                min={1}
                max={52}
                value={rule.interval || ""}
                onChange={(e) => change({ ...rule, interval: Number(e.target.value) })}
              />
            </label>
            <select
              aria-label={copy("Repeat unit")}
              className={style}
              value={rule.unit}
              onChange={(e) => change({ ...rule, unit: e.target.value as RepeatRule["unit"] })}>
              <option value="days">{copy("Days")}</option>
              <option value="weeks">{copy("Weeks")}</option>
              <option value="months">{copy("Months")}</option>
            </select>
            <select
              aria-label={copy("Ends")}
              className={style}
              value={rule.until === undefined ? "count" : "date"}
              onChange={(e) => change({ ...rule, until: e.target.value === "count" ? undefined : "" })}>
              <option value="count">{copy("Ends after")}</option>
              <option value="date">{copy("Ends on")}</option>
            </select>
            {rule.until === undefined ? (
              <label>
                <input
                  type="number"
                  min={2}
                  max={52}
                  className={style + " w-16"}
                  value={rule.count || ""}
                  onChange={(e) => change({ ...rule, count: Number(e.target.value) })}
                />{" "}
                {copy("posts")}
              </label>
            ) : (
              <input
                className={style}
                aria-label={copy("End date")}
                type="date"
                value={rule.until}
                onChange={(e) => change({ ...rule, until: e.target.value })}
              />
            )}
          </div>
          {dates &&
            (dates.length > 0 ? (
              <details className="text-muted-foreground">
                <summary className="cursor-pointer">
                  {copy("{{count}} posts including the first. Edit or cancel each separately.", {
                    count: dates.length + 1,
                  })}
                </summary>
                <p className="max-h-24 overflow-auto">
                  {dates.map((d) => new Date(d).toLocaleDateString(locale, { dateStyle: "medium" })).join(" · ")}
                </p>
              </details>
            ) : (
              <p role="alert" className="text-destructive">
                {copy("Choose 2–52 posts and a valid time for every date.")}
              </p>
            ))}
        </>
      )}
    </div>
  );
}
