"use client";

import { useState } from "react";

import { format } from "date-fns";

import { useFeatures } from "@/hooks/use-features";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { repeatPlan, type RepeatRule, type StoredRepeatRule } from "@/lib/posting/repeat-dates";
import { parseLocalScheduledDateTime } from "@/lib/validations/scheduled-time";

function invalidRule(rule: RepeatRule | null, first: Date | null) {
  return (
    !!rule &&
    (!Number.isInteger(rule.interval) ||
      rule.interval < 1 ||
      rule.interval > 365 ||
      (rule.until === undefined
        ? rule.count !== null && (!Number.isInteger(rule.count) || rule.count < 1)
        : !rule.until || (!!first && rule.until < format(first, "yyyy-MM-dd"))))
  );
}

export function useRepeatSchedule(previous?: StoredRepeatRule | null) {
  const enabled = useFeatures().hasFeature("BIGBANG");
  const [rule, setRule] = useState<RepeatRule | null>(previous ?? null);
  const { copy } = useUiCopy();
  return {
    invalid: (date: string, time: string) => enabled && invalidRule(rule, parseLocalScheduledDateTime(date, time)),
    picker: (date: string, time: string) =>
      enabled ? <RepeatPicker first={parseLocalScheduledDateTime(date, time)} rule={rule} change={setRule} /> : null,
    plan: (first: Date) => {
      try {
        return repeatPlan(first, enabled ? rule : null, previous);
      } catch {
        throw new Error(copy("Invalid dates."));
      }
    },
    reset: () => setRule(previous ?? null),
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
  const { copy } = useUiCopy();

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
                    count: rule ? rule.count : 4,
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
                required
                min={1}
                max={365}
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
              value={rule.until === undefined ? (rule.count === null ? "never" : "count") : "date"}
              onChange={(e) =>
                change({
                  ...rule,
                  until: e.target.value === "date" ? "" : undefined,
                  count: e.target.value === "never" ? null : (rule.count ?? 4),
                })
              }>
              <option value="never">{copy("Never")}</option>
              <option value="count">{copy("Ends after")}</option>
              <option value="date">{copy("Ends on")}</option>
            </select>
            {rule.until === undefined && rule.count === null ? null : rule.until === undefined ? (
              <label>
                <input
                  type="number"
                  required
                  min={1}
                  className={style + " w-16"}
                  value={rule.count || ""}
                  onChange={(e) => change({ ...rule, count: Number(e.target.value) })}
                />{" "}
                {copy("Posts")}
              </label>
            ) : (
              <input
                className={style}
                aria-label={copy("End date")}
                type="date"
                required
                min={first ? format(first, "yyyy-MM-dd") : undefined}
                value={rule.until}
                onChange={(e) => change({ ...rule, until: e.target.value })}
              />
            )}
          </div>
          {invalidRule(rule, first) && (
            <p role="alert" className="text-sm text-destructive">
              {copy("Invalid dates.")}
            </p>
          )}
        </>
      )}
    </div>
  );
}
