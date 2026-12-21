"use client";

import { useEffect, useMemo, useState } from "react";

import Link from "next/link";

import { Feature } from "@prisma/client";

import { HelpLink } from "@/components/help-link";
import { useScheduleCalendarState } from "@/components/schedule-calendar-context";
import { useAccounts } from "@/hooks/use-accounts";
import { useWorkspaceReadOnly } from "@/hooks/use-billing";
import { useFeatures } from "@/hooks/use-features";
import { usePostingSlots } from "@/hooks/use-posting-slots";
import { useCalendarPosts } from "@/hooks/use-posts";
import { useScopedPostingSlots } from "@/hooks/use-scheduling";
import {
  buildCalendarEntries,
  computeSlotMarkerSet,
  hasSlotMarkers,
  scopesWithGeneral,
  toCalendarInstances,
  type CalendarFeedItem,
} from "@/lib/calendar-entries";
import { addDays, addMonths, getCalendarRange, getPeriodLabel } from "@/lib/calendar-range";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { slotCreateHref } from "@/lib/scheduling/slot-link";

import { ScheduleCalendarView, type CalendarActionProps } from "./visual/schedule-calendar";

/**
 * Responsive calendar for posting slots and scheduled posts. Week is the
 * default view; month and week use grids on larger screens and switch to
 * touch-friendly agendas on mobile.
 */
export function ScheduleCalendar({ category = null }: { category?: string | null }) {
  const { copy, locale } = useUiCopy();
  const { hasFeature } = useFeatures();
  const bigbang = hasFeature(Feature.BIGBANG);
  const readOnly = useWorkspaceReadOnly();
  const { view, setView, anchorDate, setAnchorDate } = useScheduleCalendarState();
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const interval = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(interval);
  }, []);

  const range = useMemo(() => getCalendarRange(view, anchorDate), [anchorDate, view]);
  const { data: accounts } = useAccounts();
  // BIGBANG reads scoped slots (general + per platform + per category); everyone
  // else keeps the plain slot list and the same requests as before.
  const { data: legacySlots = [], isLoading: legacySlotsLoading } = usePostingSlots(!bigbang);
  const { data: scoped, isLoading: scopedLoading } = useScopedPostingSlots(null, bigbang);
  const calendarCategory = bigbang ? category : null;
  const { data: posts, isLoading: postsLoading } = useCalendarPosts(range.fetchStart, range.fetchEnd, calendarCategory);
  const slotsLoading = bigbang ? scopedLoading : legacySlotsLoading;

  const markers = useMemo(
    () =>
      bigbang
        ? computeSlotMarkerSet({
            scopes: scopesWithGeneral(scoped?.slots ?? [], scoped?.scopes ?? []),
            categoryFilter: calendarCategory,
            accounts: accounts?.map((account) => ({ id: account.id, platform: account.platform })) ?? [],
          })
        : { general: legacySlots, accounts: [] },
    [accounts, bigbang, calendarCategory, legacySlots, scoped],
  );

  const entriesByDay = useMemo(() => {
    const platforms = new Map(accounts?.map((account) => [account.id, account.platform]));
    return buildCalendarEntries({
      instances: (posts ?? []).flatMap((item) => toCalendarInstances(item as CalendarFeedItem, platforms, bigbang)),
      markers,
      rangeStart: range.fetchStart,
      rangeEnd: range.fetchEnd,
    });
  }, [accounts, bigbang, markers, posts, range.fetchEnd, range.fetchStart]);

  const summary = useMemo(() => {
    let open = 0;
    let scheduled = 0;
    let posted = 0;

    for (const entries of entriesByDay.values()) {
      for (const entry of entries) {
        if (entry.time < range.periodStart || entry.time >= range.periodEnd) continue;
        if (entry.isSlot && entry.posts.length === 0 && entry.time > now) open += 1;
        scheduled += entry.posts.filter(
          (post) =>
            post.status === "scheduled" ||
            post.status === "pending" ||
            (post.status === "external" && entry.time > now),
        ).length;
        posted += entry.posts.filter((post) => post.status === "published").length;
      }
    }

    return { open, scheduled, posted };
  }, [entriesByDay, now, range.periodEnd, range.periodStart]);

  const move = (direction: -1 | 1) => {
    setAnchorDate((current) => {
      if (view === "month") return addMonths(current, direction);
      return addDays(current, direction * (view === "week" ? 7 : 1));
    });
  };

  const isLoading = slotsLoading || postsLoading;
  const periodLabel = getPeriodLabel(view, range, locale);

  return (
    <ScheduleCalendarView
      view={view}
      periodLabel={periodLabel}
      range={range}
      anchorDate={anchorDate}
      now={now}
      entriesByDay={entriesByDay}
      summary={summary}
      isLoading={isLoading}
      showEmptySlots={!readOnly && !slotsLoading && !hasSlotMarkers(markers)}
      slotHint={readOnly ? copy("Saved posts appear here") : undefined}
      help={
        <HelpLink path="/scheduling" className="mb-3">
          {copy("Calendar, timezones, and posting slots")} · {Intl.DateTimeFormat().resolvedOptions().timeZone}
          {bigbang && !calendarCategory && <> · {copy("General slots")}</>}
        </HelpLink>
      }
      setAnchorDate={setAnchorDate}
      setView={setView}
      move={move}
      onToday={() => setAnchorDate(new Date())}
      renderAction={(props) => <CalendarLink {...props} bigbang={bigbang} category={calendarCategory} />}
    />
  );
}
function CalendarLink({
  target,
  bigbang,
  category,
  ...props
}: CalendarActionProps & { bigbang: boolean; category: string | null }) {
  const readOnly = useWorkspaceReadOnly();
  if (readOnly && target.kind !== "post") return null;
  const href =
    target.kind === "post"
      ? `/posts/${target.id}`
      : target.kind === "slot"
        ? slotCreateHref({
            slotId: target.id,
            platforms: target.platforms,
            accountIds: target.accountIds,
            category,
            bigbang,
          })
        : target.kind === "settings"
          ? "/workspaces/settings#posting-slots"
          : "/schedule";
  return <Link href={href} {...props} />;
}
