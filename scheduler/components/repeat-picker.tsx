"use client";

import { useState } from "react";

import { useFeatures } from "@/hooks/use-features";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { repeatPlan, type RepeatRule, type StoredRepeatRule } from "@/lib/posting/repeat-dates";
import { parseLocalScheduledDateTime } from "@/lib/validations/scheduled-time";

/** `first` is the first calendar day of the series, or null while no valid time is chosen. */
function invalidRule(rule: RepeatRule | null, first: string | null) {
  return (
    !!rule &&
    (!Number.isInteger(rule.interval) ||
      rule.interval < 1 ||
      rule.interval > 365 ||
      (rule.until === undefined
        ? rule.count !== null && (!Number.isInteger(rule.count) || rule.count < 1)
        : !rule.until || (!!first && rule.until < first)))
  );
}

export function useRepeatSchedule(previous?: StoredRepeatRule | null) {
  const [rule, setRule] = useState<RepeatRule | null>(previous ?? null);
  return useRepeatRule({ rule, setRule, previous });
}

/** The repeat controls for a rule the caller stores, in the browser's timezone or an explicit one. */
export function useRepeatRule({
  rule,
  setRule,
  previous,
  timeZone,
}: {
  rule: RepeatRule | null;
  setRule: (rule: RepeatRule | null) => void;
  previous?: StoredRepeatRule | null;
  timeZone?: string;
}) {
  const enabled = useFeatures().hasFeature("BIGBANG");
  const { copy } = useUiCopy();
  const firstDay = (date: string, time: string) => (parseLocalScheduledDateTime(date, time, timeZone) ? date : null);
  return {
    edited: enabled && JSON.stringify(rule) !== JSON.stringify(previous ?? null),
    invalid: (date: string, time: string) => enabled && invalidRule(rule, firstDay(date, time)),
    picker: (date: string, time: string) =>
      enabled ? <RepeatPicker first={firstDay(date, time)} rule={rule} change={setRule} /> : null,
    plan: (first: Date) => {
      try {
        return repeatPlan(first, enabled ? rule : null, previous, timeZone);
      } catch {
        throw new Error(copy("Invalid dates."));
      }
    },
    reset: () => setRule(previous ?? null),
  };
}

function repeatPreset({ unit, interval }: RepeatRule) {
  if (unit === "weeks" && interval === 1) return "weekly";
  if (unit === "months" && interval === 1) return "monthly";
  return unit === "months" && interval === 3 ? "quarterly" : "custom";
}

/** The chosen rule in the picker's own words, for a confirmation. */
export function RepeatSummary({ rule }: { rule: RepeatRule }) {
  const { copy } = useUiCopy();
  const preset = repeatPreset(rule);
  const every =
    preset === "weekly"
      ? copy("Weekly")
      : preset === "monthly"
        ? copy("Monthly")
        : preset === "quarterly"
          ? copy("Every 3 months")
          : `${copy("Every")} ${rule.interval} ${copy(rule.unit === "days" ? "Days" : rule.unit === "weeks" ? "Weeks" : "Months")}`;
  const ends = rule.until
    ? `${copy("Ends on")} ${rule.until}`
    : rule.count === null
      ? `${copy("Ends")}: ${copy("Never")}`
      : `${copy("Ends after")} ${rule.count} ${copy("Posts")}`;
  return (
    <>
      {copy("Repeat")} · {every} · {ends}
    </>
  );
}

function RepeatPicker({
  first,
  rule,
  change,
}: {
  first: string | null;
  rule: RepeatRule | null;
  change: (rule: RepeatRule | null) => void;
}) {
  const { copy } = useUiCopy();

  const style = "rounded-md border bg-background px-2 py-1.5 text-sm";
  const preset = rule ? repeatPreset(rule) : "none";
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
                min={first ?? undefined}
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
