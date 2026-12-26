"use client";

import { useMemo, useState } from "react";

import { Check, Loader2, Zap } from "lucide-react";

import { PlatformIconBadge } from "@/components/platform-icons";
import { DateTimeField, ScheduleDateTimePicker } from "@/components/schedule-date-time-picker";
import type { SchedulingState } from "@/components/scheduling/use-scheduling-state";
import { useConfirm } from "@/components/ui/confirm";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { UiCopy } from "@/components/ui-copy";
import { getPlatformName } from "@/components/visual/platforms";
import { SectionLink as Link } from "@/components/visual/section-link";
import { workspaceHref } from "@/components/workspaces/workspace-href";
import { useNextSlots } from "@/hooks/use-scheduling";
import { scheduledTimeMessage } from "@/lib/i18n/scheduled-time-display";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import {
  canStaggerPlatforms,
  distinctPlatforms,
  earliestWallTime,
  effectivePlatformTimes,
  joinWallTime,
  platformTimeErrors,
  scheduleFromNextSlots,
  splitWallTime,
  unlockedAccounts,
  type ScheduleAccount,
} from "@/lib/scheduling/per-platform-times";
import { parseLocalScheduledDateTime } from "@/lib/validations/scheduled-time";

/**
 * Schedule section for BIGBANG users: "next slot" computed on the server for
 * the selected accounts and category (one time per platform), the usual custom
 * date/time picker, and a toggle for a different time per platform.
 */
export function BigBangSchedulePicker({
  scheduledDate,
  scheduledTime,
  onScheduledDateChange,
  onScheduledTimeChange,
  accounts: allAccounts,
  scheduling,
  workspaceId = null,
  excludePostId,
  after,
  timeZone,
}: {
  after?: Date | null;
  scheduledDate: string;
  scheduledTime: string;
  onScheduledDateChange: (value: string) => void;
  onScheduledTimeChange: (value: string) => void;
  /** The accounts the post goes to, including ones that already published. */
  accounts: ScheduleAccount[];
  scheduling: SchedulingState | Pick<SchedulingState, "categoryId">;
  workspaceId?: string | null;
  /** Post being edited, so its own time doesn't occupy a slot. */
  excludePostId?: string;
  /** Zone the wall times are in. Defaults to the browser's. */
  timeZone?: string;
}) {
  const { copy, locale } = useUiCopy();
  const confirm = useConfirm();
  const instant = (wall: string) => {
    const { date, time } = splitWallTime(wall);
    return parseLocalScheduledDateTime(date, time, timeZone)?.getTime() ?? Number.NaN;
  };
  // A team review has a single planned time. Only personal posts can stagger.
  const stagger = "perPlatform" in scheduling ? scheduling : undefined;
  const lockedAccountIds = stagger?.lockedAccountIds;
  // Accounts that already published keep their time: shown read-only, never scheduled again.
  const accounts = useMemo(
    () => (lockedAccountIds ? unlockedAccounts(allAccounts, lockedAccountIds) : allAccounts),
    [allAccounts, lockedAccountIds],
  );
  const publishedPlatforms = useMemo(
    () =>
      distinctPlatforms(allAccounts.filter((account) => lockedAccountIds?.has(account.id))).filter(
        (platform) => !distinctPlatforms(accounts).includes(platform),
      ),
    [accounts, allAccounts, lockedAccountIds],
  );
  const platforms = useMemo(() => distinctPlatforms(accounts), [accounts]);
  const canStagger = !!stagger && canStaggerPlatforms(accounts);
  const staggering = stagger?.perPlatform && canStagger;
  const singleWall = joinWallTime(scheduledDate, scheduledTime);
  const times = effectivePlatformTimes(platforms, staggering ? stagger.platformTimes : {}, singleWall);
  const errors = staggering ? platformTimeErrors(platforms, times, singleWall, undefined, timeZone) : {};

  const request = {
    accountIds: accounts.map((account) => account.id),
    categoryId: scheduling.categoryId,
    workspaceId,
    excludePostId,
    after: after?.toISOString(),
    timeZone,
  };
  const next = useNextSlots({ ...request, ...(!stagger && { sharedTime: true }) });
  const noShared = !stagger && accounts.length > 1 && next.data?.platforms.length === 0;
  const scope = JSON.stringify([workspaceId, scheduling.categoryId, [...request.accountIds].sort()]);
  const [appliedScope, setAppliedScope] = useState<string | null>(null);
  const nextSchedule = useMemo(
    () => (next.data ? scheduleFromNextSlots(next.data.platforms, timeZone) : null),
    [next.data, timeZone],
  );

  const formatTime = (value: string) => {
    const at = value.length === 16 ? instant(value) : Date.parse(value);
    // Keep an invalid local wall time visible instead of displaying the next hour.
    if (!Number.isFinite(at)) return value.replace("T", " · ");
    return new Intl.DateTimeFormat(locale, {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZone,
    }).format(at);
  };
  const nextSummary = (() => {
    const platformSlots = next.data?.platforms ?? [];
    if (noShared)
      return copy("No shared slot. Choose a custom time for all accounts or schedule each account separately.");
    if (next.data && platformSlots.length === 0) return copy("Pick a custom time below or free up a slot.");
    if (platformSlots.length === 0) return "";
    if (new Set(platformSlots.map((slot) => slot.scheduledFor)).size === 1)
      return formatTime(platformSlots[0].scheduledFor);
    return platformSlots
      .map((slot) => `${getPlatformName(slot.platform)} · ${formatTime(slot.scheduledFor)}`)
      .join(" · ");
  })();
  const nextIsSelected =
    nextSchedule !== null &&
    Object.entries(nextSchedule.platformTimes).every(([platform, wall]) => times[platform] === wall) &&
    Boolean(singleWall);

  const replaceTimes = copy("This will replace the individual times for this post.");
  const applyNext = () => {
    if (!nextSchedule) return;
    // Only times the user set apart are worth asking about, not ones taken from slots or all the same.
    const individual = appliedScope === null && new Set(Object.values(times)).size > 1;
    if (staggering && individual && !nextIsSelected) confirm(replaceTimes, () => takeNext(nextSchedule));
    else takeNext(nextSchedule);
  };
  const takeNext = (nextSchedule: NonNullable<ReturnType<typeof scheduleFromNextSlots>>) => {
    setAppliedScope(scope);
    const { date, time } = splitWallTime(nextSchedule.earliest);
    stagger?.setPlatformTimes(nextSchedule.platformTimes);
    stagger?.setPerPlatform(nextSchedule.perPlatform && canStagger);
    onScheduledDateChange(date);
    onScheduledTimeChange(time);
  };

  const setStaggering = (on: boolean) => {
    if (!on && new Set(Object.values(times)).size > 1)
      confirm(copy("Use one time for all remaining destinations?") + " " + replaceTimes, () => applyStaggering(false));
    else applyStaggering(on);
  };
  const applyStaggering = (on: boolean) => {
    setAppliedScope(null);
    stagger?.setPerPlatform(on);
    if (!on) return;
    // Start from the time already chosen, or from the suggested next slots.
    const fallback = singleWall || nextSchedule?.earliest || "";
    const base = effectivePlatformTimes(platforms, stagger?.platformTimes ?? {}, fallback);
    stagger?.setPlatformTimes(singleWall ? base : { ...base, ...nextSchedule?.platformTimes });
    if (!singleWall && fallback) {
      const { date, time } = splitWallTime(fallback);
      onScheduledDateChange(date);
      onScheduledTimeChange(time);
    }
  };

  const setPlatformTime = (platform: string, value: string) => {
    setAppliedScope(null);
    const updated = { ...times, [platform]: value };
    stagger?.setPlatformTimes(updated);
    // The single time follows the earliest platform, so validation and previews have one representative time.
    const earliest = earliestWallTime(updated, timeZone);
    if (earliest) {
      const { date, time } = splitWallTime(earliest);
      onScheduledDateChange(date);
      onScheduledTimeChange(time);
    }
  };

  const hasAccounts = accounts.length > 0;

  return (
    <div className="space-y-3">
      <Label className="text-sm font-medium">
        {copy("Schedule")} · {timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone}
      </Label>
      {after && (
        <p role="status" className="text-sm text-amber-500">
          {copy("Schedule after the source post")} · {formatTime(after.toISOString())}
        </p>
      )}

      {publishedPlatforms.length > 0 ? (
        <ul className="space-y-1" aria-label={copy("Published")}>
          {publishedPlatforms.map((platform) => (
            <li key={platform} className="flex items-center gap-2 text-sm text-muted-foreground">
              <PlatformIconBadge platform={platform} className="size-5" iconClassName="text-[10px]" />
              <span className="font-medium text-foreground">{getPlatformName(platform)}</span>
              <span className="ms-auto inline-flex items-center gap-1 text-xs">
                <Check className="h-3.5 w-3.5" aria-hidden />
                {copy("Published")}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      <>
        <button
          type="button"
          disabled={!nextSchedule}
          data-active={nextIsSelected}
          onClick={applyNext}
          className="group flex min-h-12 w-full items-center gap-3 rounded-lg border border-border bg-card px-3 py-2 text-start transition-colors hover:border-primary/30 hover:bg-primary/5 disabled:pointer-events-none disabled:opacity-60 data-[active=true]:border-primary/40 data-[active=true]:bg-primary/10">
          {next.isFetching ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" aria-hidden />
          ) : (
            <Zap className="h-4 w-4 shrink-0 text-primary" aria-hidden />
          )}
          <span className="flex min-w-0 flex-col">
            <span className="text-sm font-medium text-foreground group-data-[active=true]:text-primary">
              {copy("Schedule for next slot")}
            </span>
            <span className="text-xs text-muted-foreground tabular-nums">
              {hasAccounts
                ? next.error && !next.data
                  ? next.error.message
                  : nextSummary || copy("Finding the next open slot…")
                : copy("Select at least one account to find the next slot.")}
            </span>
          </span>
          {nextIsSelected ? <Check className="ml-auto h-4 w-4 shrink-0 text-primary" aria-hidden /> : null}
        </button>
        {noShared && <IndividualSuggestions request={request} formatTime={formatTime} />}
        {appliedScope && appliedScope !== scope && !nextIsSelected && (
          <p role="alert" className="text-sm text-amber-700 dark:text-amber-300">
            {copy("Accounts or category changed. Review the times or select the next slot again.")}
          </p>
        )}

        <div className="flex items-center gap-3">
          <span className="h-px flex-1 bg-border" />
          <span className="text-xs text-muted-foreground">{copy("or pick a custom time")}</span>
          <span className="h-px flex-1 bg-border" />
        </div>
      </>
      {staggering && <p className="text-sm font-medium">{copy("By platform")}</p>}
      {staggering ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {platforms.map((platform) => (
            <div key={platform} className="min-w-0 space-y-1">
              <div className="flex items-center gap-2">
                <PlatformIconBadge platform={platform} className="size-5" iconClassName="text-[10px]" />
                <span className="text-sm font-medium">{getPlatformName(platform)}</span>
              </div>
              <DateTimeField
                timeZone={timeZone}
                value={times[platform]}
                onChange={(value) => setPlatformTime(platform, value)}
                className="space-y-0"
              />
              {errors[platform] ? (
                <p role="alert" className="text-xs text-destructive">
                  {scheduledTimeMessage(errors[platform], copy)}
                </p>
              ) : null}
            </div>
          ))}
        </div>
      ) : (
        <ScheduleDateTimePicker
          hideLabel
          timeZone={timeZone}
          scheduledDate={scheduledDate}
          scheduledTime={scheduledTime}
          onScheduledDateChange={(value) => {
            setAppliedScope(null);
            onScheduledDateChange(value);
          }}
          onScheduledTimeChange={(value) => {
            setAppliedScope(null);
            onScheduledTimeChange(value);
          }}
        />
      )}

      {canStagger ? (
        <div className="flex items-center gap-2">
          <Switch id="schedule-per-platform" checked={stagger.perPlatform} onCheckedChange={setStaggering} />
          <Label htmlFor="schedule-per-platform" className="cursor-pointer text-sm font-normal">
            {copy("Different time per platform")}
          </Label>
        </div>
      ) : null}

      {singleWall && (
        <ul aria-live="polite" className="rounded-lg border divide-y px-3 text-sm">
          {platforms.map((platform) => {
            const wall = times[platform];
            const suggested = next.data?.platforms.find(
              (row) => row.platform === platform && new Date(row.scheduledFor).getTime() === instant(wall),
            );
            const rule = suggested
              ? {
                  general: copy("General slots"),
                  account: copy("Account"),
                  category: copy("Category"),
                  category_account: copy("Category") + " + " + copy("Account"),
                }[suggested.source]
              : copy("Custom");
            return (
              <li key={platform} className="flex flex-wrap justify-between py-2">
                <strong>
                  {getPlatformName(platform)} · <span className="font-normal text-muted-foreground">{rule}</span>
                </strong>
                {wall ? formatTime(wall) : "—"}
                {after && instant(wall) <= after.getTime() && (
                  <p role="alert" className="basis-full text-destructive">
                    {copy("The scheduled time must be after the source post.")}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">
        <UiCopy
          source="Slots come from your <part1>Settings</part1>, including platform and category overrides."
          components={{
            part1: (
              <Link
                href={workspaceHref("/workspaces/settings", workspaceId) + "#posting-slots"}
                className="underline underline-offset-2 hover:text-foreground"
              />
            ),
          }}
        />
      </p>
    </div>
  );
}

function IndividualSuggestions({
  request,
  formatTime,
}: {
  request: Parameters<typeof useNextSlots>[0];
  formatTime: (value: string) => string;
}) {
  const { data } = useNextSlots(request);
  if (!data?.accounts.length) return null;
  return (
    <ul className="text-sm text-muted-foreground">
      {data.accounts.map((row) => (
        <li key={row.accountId}>
          {getPlatformName(row.platform)} · {formatTime(row.scheduledFor)}
        </li>
      ))}
    </ul>
  );
}
