"use client";

import { useState } from "react";

import { useQuery } from "@tanstack/react-query";

import { PlatformIconBadge } from "@/components/platform-icons";
import { getAnalyticsJson, toSearchParams } from "@/hooks/use-analytics";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { YouTubeChannelReport } from "@/lib/post-analytics/youtube-channel";

import { formatDuration, formatNumber } from "../format";

import type { AnalyticsFilters } from "./queries";

export function YouTubeChannelAnalytics({
  filters,
}: {
  filters: Pick<AnalyticsFilters, "workspace" | "accountId" | "period" | "from" | "to">;
}) {
  const { copy, locale } = useUiCopy();
  const [accountId, setAccountId] = useState<string>();
  const params = toSearchParams({ ...filters, accountId: filters.accountId ?? accountId });
  const query = useQuery({
    queryKey: ["analytics", "youtube-channel", params],
    queryFn: () =>
      getAnalyticsJson<YouTubeChannelReport>(
        `/api/dashboard/analytics/youtube?${params}`,
        copy("Failed to load analytics"),
      ),
    staleTime: 5 * 60_000,
  });
  const report = query.data;
  const metrics = report?.metrics;
  const gained = metrics?.subscribersGained;
  const lost = metrics?.subscribersLost;
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });
  const dateRange = report ? date.formatRange(new Date(report.startDate), new Date(report.endDate)) : null;

  return (
    <section className="space-y-4 rounded-2xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <PlatformIconBadge platform="youtube" className="size-8" />
          <div>
            <h2 className="text-sm font-semibold">{copy("YouTube channel analytics")}</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              {dateRange
                ? copy("{{range}} · Pacific time · Source: YouTube", { range: dateRange })
                : copy("Source: YouTube")}
            </p>
          </div>
        </div>
        {!filters.accountId && report?.channels.length ? (
          <label className="grid gap-1 text-xs text-muted-foreground">
            {copy("Channel")}
            <select
              className="max-w-56 rounded-md border border-input bg-background px-2 py-1 text-sm text-foreground"
              value={report.accountId ?? ""}
              onChange={(event) => setAccountId(event.target.value)}>
              {report.channels.map((channel) => (
                <option key={channel.id} value={channel.id}>
                  {channel.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
      {query.isPending && (
        <p role="status" className="text-sm text-muted-foreground">
          {copy("Loading channel analytics…")}
        </p>
      )}
      {(query.isError || report?.status === "unavailable") && (
        <p role="status" className="text-sm text-muted-foreground">
          {copy("Channel analytics are unavailable right now.")}
        </p>
      )}
      {report?.status === "no_data" && (
        <p className="text-sm text-muted-foreground">
          {report.accountId
            ? copy("YouTube hasn’t reported channel metrics for these dates yet.")
            : copy("Connect a YouTube channel to see its analytics.")}
        </p>
      )}
      {report?.status === "ok" && (
        <div className="grid gap-4 md:grid-cols-2">
          <dl className="grid grid-cols-2 gap-3 rounded-xl border border-border p-3">
            <div>
              <dt className="text-xs text-muted-foreground">{copy("Watch time")}</dt>
              <dd className="mt-1 text-xl font-semibold tabular-nums">
                {formatDuration(
                  metrics?.estimatedMinutesWatched === undefined ? undefined : metrics.estimatedMinutesWatched * 60,
                  locale,
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{copy("Average view duration")}</dt>
              <dd className="mt-1 text-xl font-semibold tabular-nums">
                {formatDuration(metrics?.averageViewDuration, locale)}
              </dd>
            </div>
          </dl>
          <dl className="grid grid-cols-2 gap-3 rounded-xl border border-border p-3">
            <div>
              <dt className="text-xs text-muted-foreground">{copy("Subscribers gained")}</dt>
              <dd className="mt-1 text-xl font-semibold tabular-nums">{formatNumber(gained, locale)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{copy("Subscribers lost")}</dt>
              <dd className="mt-1 text-xl font-semibold tabular-nums">{formatNumber(lost, locale)}</dd>
            </div>
          </dl>
        </div>
      )}
    </section>
  );
}
