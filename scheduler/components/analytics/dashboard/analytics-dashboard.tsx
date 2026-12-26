"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { AlertTriangle, BarChart3, Info } from "lucide-react";
import { toast } from "sonner";

import { PlatformFilter } from "@/components/platform-filter";
import { PlatformIconBadge } from "@/components/platform-icons";
import {
  PlatformAnalyticsUnavailable,
  PlatformSupportCaption,
  PlatformSupportPanel,
} from "@/components/platform-support";
import { Button } from "@/components/ui/button";
import { getPlatformName } from "@/components/visual/platforms";
import { SectionLink as Link } from "@/components/visual/section-link";
import { workspaceHref } from "@/components/workspaces/workspace-href";
import { reconnectHref } from "@/lib/accounts/reconnect-navigation";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { PlatformSupport } from "@/lib/platform-support";
import { POST_TYPES, METRIC_FILTERS } from "@/lib/post-analytics/filters";
import { ANALYTICS_PERIODS, type AnalyticsPeriod } from "@/lib/post-analytics/periods";
import { cn } from "@/lib/utils";

import { formatMetricValue, formatPercent, formatNumber } from "../format";
import { useAnalyticsLabels } from "../labels";
import { MetricTile } from "../metric-tile";

import { BestTimes } from "./best-times";
import { BreakdownTable } from "./breakdown-table";
import { FiltersBar, type DashboardFilters } from "./filters-bar";
import { PostsTable } from "./posts-table";
import { PublicationPicker } from "./publication-picker";
import { useAnalyticsSummary, useRefreshAnalytics, type AnalyticsFilters } from "./queries";
import { TimelineChart, TimelineViewPicker } from "./timeline-chart";

import type { TimelineMetric, TimelineView } from "./timeline-series";
import type { PostMetric } from "@simple-post/sdk/analytics";

const METRIC_TILES: TimelineMetric[] = [
  "posts",
  "views",
  "engagements",
  "engagementRate",
  "likes",
  "comments",
  "shares",
  "followers",
  "reach",
  "quotes",
  "saves",
  "clicks",
  "profileVisits",
  "follows",
  "watchTimeSeconds",
  "averageWatchTimeSeconds",
];

function Section({
  title,
  description,
  children,
  action,
  className,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("min-w-0 rounded-2xl border border-border bg-card p-5", className)}>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">{title}</h2>
          {description ? <p className="mt-0.5 text-xs text-muted-foreground">{description}</p> : null}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

export function readAnalyticsFilters(params: URLSearchParams): DashboardFilters {
  const period = params.get("period");
  const metric = METRIC_FILTERS.find((key) => key === params.get("metric"));
  const minimum = Number(params.get("minimum") ?? 1);
  const postType = POST_TYPES.find((key) => key === params.get("postType"));
  const accountId = params.get("accountId");

  return {
    ...(accountId && !accountId.includes(",") && { accountId }),
    ...(metric && { metric, minimum: Number.isSafeInteger(minimum) && minimum >= 0 ? minimum : 1 }),
    ...(postType && { postType }),
    period: ANALYTICS_PERIODS.includes(period as AnalyticsPeriod) ? (period as AnalyticsPeriod) : "last_30d",
    from: params.get("from") ?? undefined,
    to: params.get("to") ?? undefined,
    platforms: [
      ...new Set(
        params
          .getAll("platform")
          .flatMap((entry) => entry.split(","))
          .filter((platform) => platform && platform !== "linkedin"),
      ),
    ],
  };
}

export type ChangeAnalyticsFilters = (
  update: Partial<DashboardFilters> | ((current: DashboardFilters) => Partial<DashboardFilters>),
) => void;

function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function AnalyticsDashboard({
  canRecycle,
  workspaceId,
  readOnly,
  filters,
  updateFilters,
  returnHref,
  embedded = false,
  renderMetaFollowers,
  renderChannelAnalytics,
  platformSupport,
}: {
  canRecycle?: boolean;
  workspaceId?: string;
  readOnly: boolean;
  filters: DashboardFilters;
  updateFilters: ChangeAnalyticsFilters;
  returnHref: string;
  embedded?: boolean;
  renderMetaFollowers?: (filters: AnalyticsFilters) => React.ReactNode;
  renderChannelAnalytics?: (filters: AnalyticsFilters) => React.ReactNode;
  /** Which platforms work today and which are coming soon. Without it the dashboard shows no platform guidance. */
  platformSupport?: PlatformSupport;
}) {
  const { copy, locale } = useUiCopy();
  const labels = useAnalyticsLabels();
  const [timeZone] = useState(browserTimeZone);
  const [chartView, setChartView] = useState<TimelineView>("total");
  const [chartMetric, setChartMetric] = useState<TimelineMetric>("engagements");

  const reversed = filters.period === "custom" && !!filters.from && !!filters.to && filters.from > filters.to;
  const customIncomplete = filters.period === "custom" && (!filters.from || !filters.to || reversed);
  const queryFilters: AnalyticsFilters = {
    workspace: workspaceId,
    period: customIncomplete ? "last_30d" : filters.period,
    ...(filters.period === "custom" && !customIncomplete ? { from: filters.from, to: filters.to } : {}),
    timeZone,
    accountId: filters.accountId,
    postType: filters.postType,
    metric: filters.metric,
    minimum: filters.metric ? filters.minimum : undefined,
    platform: filters.platforms.join(",") || undefined,
  };
  const {
    data: summary,
    isLoading,
    isError,
    isFetching,
    isPlaceholderData,
  } = useAnalyticsSummary({ ...queryFilters, topLimit: 0 }, !customIncomplete);
  const refresh = useRefreshAnalytics();

  const runRefresh = useCallback(
    (force: boolean) =>
      refresh.mutate(
        {
          workspace: workspaceId,
          period: queryFilters.period,
          from: queryFilters.from,
          to: queryFilters.to,
          timeZone,
          ...(queryFilters.accountId && { accountIds: [queryFilters.accountId] }),
          ...(queryFilters.platform ? { platforms: queryFilters.platform.split(",") } : {}),
          force,
        },
        {
          onSuccess: (result) => {
            if (force && result.posts.failed > 0)
              toast.warning(copy("Some platforms could not be read. Check the notes below."));
          },
          // Automatic refreshes fail quietly; the cached numbers stay on screen.
          onError: (error) => {
            if (force) toast.error(error instanceof Error ? error.message : copy("Failed to refresh analytics"));
          },
        },
      ),

    [
      refresh,
      workspaceId,
      queryFilters.period,
      queryFilters.from,
      queryFilters.to,
      queryFilters.platform,
      queryFilters.accountId,
      timeZone,
      copy,
    ],
  );

  // Opening the dashboard (or a new period) reads stale numbers once, after the cached ones render.
  const refreshedKey = useRef<string | null>(null);
  const refreshKey = `${queryFilters.period}|${queryFilters.from ?? ""}|${queryFilters.to ?? ""}|${queryFilters.platform ?? ""}|${queryFilters.accountId ?? ""}`;
  useEffect(() => {
    if (
      readOnly ||
      customIncomplete ||
      !summary ||
      isPlaceholderData ||
      refresh.isPending ||
      refreshedKey.current === refreshKey
    )
      return;
    if (summary.coverage.stale === 0 && summary.coverage.pending === 0 && summary.followers.length > 0) return;
    refreshedKey.current = refreshKey;
    runRefresh(false);
  }, [readOnly, customIncomplete, summary, isPlaceholderData, refresh.isPending, refreshKey, runRefresh]);

  const supportedMetrics = useMemo(() => {
    const metrics = new Set<PostMetric>();
    for (const platform of summary?.byPlatform ?? [])
      for (const metric of platform.supportedMetrics) metrics.add(metric);
    return metrics;
  }, [summary]);

  const platforms = summary?.platforms ?? [];
  // Nothing connected can report analytics yet: explain what is supported instead of showing empty charts.
  const unsupported = Boolean(platformSupport && summary && !isError && !isPlaceholderData && platforms.length === 0);
  // A link or filter can name a platform without analytics, such as YouTube from an assistant.
  const unavailable =
    filters.platforms.length > 0 &&
    filters.platforms.every((platform) => platformSupport?.comingSoon.includes(platform))
      ? filters.platforms
      : null;
  const followerCounts = summary?.followers.flatMap((entry) => entry.current ?? []) ?? [];
  const followerTotal = followerCounts.length > 0 ? followerCounts.reduce((sum, value) => sum + value, 0) : null;
  const followerChanges = summary?.followers.flatMap((entry) => entry.change ?? []) ?? [];
  const followerChange =
    followerChanges.length > 0 && followerChanges.length === followerCounts.length
      ? followerChanges.reduce((sum, value) => sum + value, 0)
      : null;
  const tiles = METRIC_TILES.filter(
    (metric) =>
      !summary ||
      metric === chartMetric ||
      metric === "posts" ||
      metric === "engagements" ||
      metric === "engagementRate" ||
      (metric === "followers" ? followerTotal !== null : supportedMetrics.has(metric as PostMetric)),
  );
  const metricLabel = (metric: TimelineMetric) =>
    metric === "followers" ? labels.accountMetric.followers : labels.metric[metric];

  // The API reports the engagement-rate change in points; tiles show every change as relative.
  const tileChange = (metric: TimelineMetric): number | null => {
    if (!summary?.change) return null;
    if (metric !== "engagementRate") return summary.change[metric] ?? null;
    const current = summary.totals.engagementRate;
    const previous = summary.previous?.engagementRate;
    return current !== null && previous ? (current - previous) / previous : null;
  };

  const tileValue = (metric: TimelineMetric): string => {
    if (!summary) return "—";
    if (metric === "followers") return formatMetricValue("engagements", followerTotal, locale);
    if (metric === "posts") return formatMetricValue("engagements", summary.totals.posts, locale);
    if (metric === "engagementRate") return formatPercent(summary.totals.engagementRate, locale, 2);
    if (metric === "engagements") return formatMetricValue("engagements", summary.totals.engagements, locale);
    return formatMetricValue(metric, summary.totals.metrics[metric as PostMetric], locale);
  };

  const periodLabel =
    filters.period === "custom"
      ? copy("Custom range")
      : labels.period[filters.period as Exclude<AnalyticsPeriod, "custom">];

  const Root = embedded ? "section" : "main";
  return (
    <Root className="mx-auto max-w-6xl px-[clamp(18px,4vw,48px)] py-8 sm:py-6">
      <header className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">{copy("Analytics Dashboard")}</h1>
        {!unsupported && !unavailable && (
          <FiltersBar
            filters={filters}
            onChange={updateFilters}
            onRefresh={() => runRefresh(true)}
            refreshing={refresh.isPending}
            lastUpdatedAt={summary?.coverage.lastUpdatedAt ?? null}
            readOnly={readOnly || customIncomplete}
          />
        )}
      </header>
      {unavailable ? (
        <PlatformAnalyticsUnavailable platforms={unavailable} onShowAll={() => updateFilters({ platforms: [] })} />
      ) : unsupported && platformSupport ? (
        <PlatformSupportPanel feature="analytics" support={platformSupport} workspaceId={workspaceId} />
      ) : (
        <div className="space-y-5">
          {summary && summary.notices.length > 0 && (
            <div className="space-y-2">
              {summary.notices.map((notice) => (
                <div
                  key={notice.accountId}
                  className={cn(
                    "flex flex-wrap items-center gap-3 rounded-xl border px-4 py-2.5 text-sm",
                    notice.reconnectRecommended
                      ? "border-amber-500/30 bg-amber-500/10"
                      : "border-border bg-card text-muted-foreground",
                  )}>
                  {notice.reconnectRecommended ? (
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
                  ) : (
                    <Info className="h-4 w-4 shrink-0" aria-hidden />
                  )}
                  <PlatformIconBadge platform={notice.platform} className="size-5" />
                  <span className="min-w-0 flex-1">
                    {notice.username ? (
                      <span className="font-medium">@{notice.username.replace(/^@/, "")} · </span>
                    ) : null}
                    {notice.message}
                  </span>
                  {notice.reconnectRecommended && !readOnly && (
                    <Button asChild size="sm" variant="outline">
                      <Link href={notice.reconnectUrl ?? reconnectHref(notice.accountId, returnHref, workspaceId)}>
                        {copy("Reconnect")}
                      </Link>
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}

          <PlatformFilter
            platforms={platforms}
            selected={filters.platforms}
            comingSoon={platformSupport?.comingSoon}
            onChange={(update) =>
              updateFilters((current) => ({ platforms: update(current.platforms), accountId: undefined }))
            }
          />
          {platformSupport && <PlatformSupportCaption support={platformSupport} className="-mt-2" />}

          <PublicationPicker
            filters={filters}
            update={updateFilters}
            accounts={summary?.accountChoices ?? summary?.byAccount ?? []}
          />
          {!customIncomplete &&
          (filters.accountId
            ? summary?.accountChoices?.some((a) => a.accountId === filters.accountId && a.platform === "youtube")
            : filters.platforms.includes("youtube") ||
              (filters.platforms.length === 0 && platforms.length === 1 && platforms[0] === "youtube"))
            ? renderChannelAnalytics?.(queryFilters)
            : null}

          {customIncomplete ? (
            <div className="rounded-2xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
              {reversed ? (
                <span role="alert">
                  {copy("Invalid dates.")} {copy("From")} ≤ {copy("To")}
                </span>
              ) : (
                copy("Pick a start and end date for the custom range.")
              )}
            </div>
          ) : null}

          {isError && !customIncomplete ? (
            <div className="rounded-2xl border border-destructive/30 bg-destructive/10 p-4 text-sm">
              {copy("Analytics could not be loaded. Please try again.")}
            </div>
          ) : null}

          {!customIncomplete && (
            <>
              {summary && (
                <div className="space-y-1 text-sm text-muted-foreground">
                  {filters.accountId &&
                    summary.accountChoices?.some(
                      (a) => a.accountId === filters.accountId && ["instagram", "facebook"].includes(a.platform),
                    ) &&
                    renderMetaFollowers?.(queryFilters)}
                  <p>
                    {copy("A post sent to several accounts counts once per account in the account rows.")}{" "}
                    {copy("Posts")} · {summary.totals.posts} · {copy("Published to accounts")} ·{" "}
                    {summary.totals.publications}
                  </p>
                  <p>
                    {copy("Reported by")} ·{" "}
                    {summary.byPlatform.map((p) => getPlatformName(p.platform)).join(", ") || copy("No data yet")} ·{" "}
                    {copy("A dash means no data was reported. Zero is a reported value.")}
                  </p>
                  {summary.coverage.lastUpdatedAt && (
                    <p>
                      {copy("Last updated")} · {new Date(summary.coverage.lastUpdatedAt).toLocaleString(locale)}
                    </p>
                  )}
                </div>
              )}
              <div
                className={cn(
                  "grid grid-cols-2 gap-2 sm:grid-cols-4 lg:[grid-template-columns:repeat(var(--tile-columns),minmax(0,1fr))]",
                  (isLoading || isFetching) && !refresh.isPending && "opacity-70",
                )}
                style={
                  {
                    "--tile-columns": tiles.length <= 8 ? tiles.length : Math.ceil(tiles.length / 2),
                  } as React.CSSProperties
                }>
                {tiles.map((metric) => (
                  <MetricTile
                    key={metric}
                    locale={locale}
                    label={metricLabel(metric)}
                    value={isLoading ? "…" : tileValue(metric)}
                    valueTitle={
                      metric === "followers" && followerTotal !== null ? formatNumber(followerTotal, locale) : undefined
                    }
                    help={metric === "followers" ? undefined : labels.metricHelp[metric]}
                    change={tileChange(metric)}
                    changeLabel={summary?.previous && metric !== "followers" ? copy("vs previous") : undefined}
                    footer={
                      metric === "followers" && followerChange !== null ? (
                        <span className="text-xs tabular-nums text-muted-foreground">
                          {new Intl.NumberFormat(locale, { signDisplay: "exceptZero" }).format(followerChange)}{" "}
                          {copy("in period")}
                        </span>
                      ) : null
                    }
                    active={chartMetric === metric}
                    onClick={() => setChartMetric(metric)}
                    className="gap-1 rounded-xl p-2.5 xl:p-3"
                  />
                ))}
              </div>

              <Section
                title={metricLabel(chartMetric)}
                action={
                  summary?.timeline[0]?.byPlatform && (
                    <TimelineViewPicker view={chartView} onChange={setChartView} label={metricLabel(chartMetric)} />
                  )
                }
                description={
                  chartMetric === "followers"
                    ? periodLabel
                    : copy("{{period}} · by publish date", { period: periodLabel })
                }>
                {summary ? (
                  <TimelineChart
                    key={JSON.stringify([chartView, filters.platforms])}
                    summary={summary}
                    metric={chartMetric}
                    view={chartView}
                  />
                ) : (
                  <div className="h-64 animate-pulse rounded-xl bg-secondary" />
                )}
              </Section>

              <Section
                title={copy("Accounts")}
                description={[
                  copy(
                    "Best times use the highest average engagement with at least two posts in the same weekday and hour.",
                  ),
                  summary?.period.timeZone,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                action={
                  <Link
                    className="text-xs text-primary underline-offset-4 hover:underline"
                    href={workspaceHref("/accounts", workspaceId)}>
                    {copy("Manage accounts")}
                  </Link>
                }>
                {summary ? (
                  <BreakdownTable accounts={summary.byAccount} />
                ) : (
                  <div className="h-28 animate-pulse rounded-xl bg-secondary" />
                )}
              </Section>

              <Section
                title={copy("Observed engagement by time")}
                description={[copy("Average engagements by the time posts were published."), summary?.period.timeZone]
                  .filter(Boolean)
                  .join(" · ")}>
                {summary ? (
                  <BestTimes bestTimes={summary.bestTimes} />
                ) : (
                  <div className="h-40 animate-pulse rounded-xl bg-secondary" />
                )}
              </Section>

              <Section title={filters.postType || filters.metric ? copy("Matching posts") : copy("All posts")}>
                <PostsTable canRecycle={canRecycle} filters={queryFilters} supportedMetrics={supportedMetrics} />
              </Section>
            </>
          )}

          {summary && !customIncomplete && (
            <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
              <BarChart3 className="h-3.5 w-3.5" aria-hidden />
              <span>
                {copy("Numbers for {{withData, number}} of {{total, number}} publications.", {
                  withData: summary.coverage.withData,
                  total: summary.coverage.publications,
                })}
              </span>
              {summary.coverage.pending > 0 ? (
                <span>
                  {copy("{{count, number}} waiting for their first read.", { count: summary.coverage.pending })}
                </span>
              ) : null}
              <span>{copy("Recent posts refresh every 15 minutes, older posts less often.")}</span>
            </p>
          )}
        </div>
      )}
    </Root>
  );
}
