"use client";

import { Area, AreaChart, Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";

import { PlatformIconBadge } from "@/components/platform-icons";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { AnalyticsSummary } from "@/hooks/use-analytics";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { cn } from "@/lib/utils";

import { formatMetricValue, formatNumber, formatPercent, SERIES_COLOR } from "../format";
import { useAnalyticsLabels } from "../labels";

import { timelineSeries, type TimelineMetric, type TimelineSeries, type TimelineView } from "./timeline-series";

export function TimelineViewPicker({
  view,
  onChange,
  label,
}: {
  view: TimelineView;
  onChange: (view: TimelineView) => void;
  label: string;
}) {
  const { copy } = useUiCopy();
  const options = { total: copy("Total"), byPlatform: copy("By platform"), byAccount: copy("By account") };
  return (
    <ToggleGroup
      type="single"
      size="sm"
      aria-label={label}
      value={view}
      onValueChange={(value) => {
        if (value) onChange(value as TimelineView);
      }}
      className="max-w-full flex-wrap gap-0.5 rounded-lg border border-border bg-background p-0.5">
      {Object.entries(options).map(([key, text]) => (
        <ToggleGroupItem
          key={key}
          value={key}
          className="flex-auto rounded-md px-2.5 text-xs text-muted-foreground transition-none">
          {text}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

function bucketLabel(
  iso: string,
  granularity: AnalyticsSummary["period"]["granularity"],
  locale: string,
  timeZone: string,
) {
  const options: Intl.DateTimeFormatOptions =
    granularity === "hour"
      ? { hour: "numeric", day: "numeric", month: "short" }
      : granularity === "month"
        ? { month: "short", year: "numeric" }
        : { month: "short", day: "numeric" };
  return new Intl.DateTimeFormat(locale, { ...options, timeZone }).format(new Date(iso));
}

export function TimelineChart({
  summary,
  metric,
  view,
}: {
  summary: AnalyticsSummary;
  metric: TimelineMetric;
  view: TimelineView;
}) {
  const { copy } = useUiCopy();
  const series = timelineSeries(summary, metric, view);
  if (series.length === 0) return <p className="py-3 text-sm text-muted-foreground">{copy("No data yet")}</p>;
  return (
    <div className={cn("grid gap-x-6 gap-y-5", series.length > 1 && "md:grid-cols-2")}>
      {series.map((item) => (
        <TimelinePlot
          key={item.key}
          series={item}
          period={summary.period}
          metric={metric}
          compact={series.length > 1}
        />
      ))}
    </div>
  );
}

/** Posts are counts per bucket (bars), other metrics are areas. */
function TimelinePlot({
  series,
  period,
  metric,
  compact,
}: {
  series: TimelineSeries;
  period: AnalyticsSummary["period"];
  metric: TimelineMetric;
  compact: boolean;
}) {
  const { copy, locale } = useUiCopy();
  const labels = useAnalyticsLabels();
  const { granularity, timeZone } = period;
  const followerMetric = metric === "followers";
  const label = followerMetric ? labels.accountMetric.followers : labels.metric[metric];
  const { data, color } = series;
  const hasValues = data.some((point) => (metric === "posts" ? Boolean(point.value) : point.value !== null));
  const config: ChartConfig = { value: color ? { label, color } : { label, theme: SERIES_COLOR } };
  const format = (value: number | null) =>
    metric === "engagementRate"
      ? formatPercent(value, locale, 2)
      : formatMetricValue(metric === "posts" || metric === "followers" ? "engagements" : metric, value, locale);

  const dateLabel = (value: string | number) =>
    bucketLabel(
      typeof value === "number" ? new Date(value).toISOString() : value,
      followerMetric ? "day" : granularity,
      locale,
      followerMetric ? "UTC" : timeZone,
    );

  const axes = (
    <>
      <CartesianGrid vertical={false} strokeDasharray="3 3" />
      <XAxis
        dataKey="start"
        tickLine={false}
        axisLine={false}
        minTickGap={24}
        type={followerMetric ? "number" : "category"}
        scale={followerMetric ? "time" : "auto"}
        domain={followerMetric ? ["dataMin", "dataMax"] : undefined}
        tickFormatter={dateLabel}
      />
      <YAxis
        domain={followerMetric ? ["dataMin - 1", "dataMax + 1"] : [0, "auto"]}
        allowDecimals={metric === "engagementRate"}
        width={58}
        tickLine={false}
        axisLine={false}
        tickFormatter={(value: number) => format(value)}
      />
      <ChartTooltip
        isAnimationActive={false}
        cursor={metric === "posts" ? { fillOpacity: 0.4 } : true}
        content={
          <ChartTooltipContent
            labelFormatter={(_, payload) => (payload?.[0]?.payload ? dateLabel(payload[0].payload.start) : "")}
            formatter={(value) => (
              <div className="flex w-full items-center justify-between gap-4">
                <span className="text-muted-foreground">{label}</span>
                <span className="font-mono font-medium tabular-nums">
                  {followerMetric ? formatNumber(Number(value), locale) : format(Number(value))}
                </span>
              </div>
            )}
          />
        }
      />
    </>
  );

  return (
    <figure className="min-w-0">
      {series.platform && (
        <figcaption className="mb-2 flex items-center gap-2 border-t border-border pt-3 text-sm font-medium">
          <PlatformIconBadge platform={series.platform} className="size-6" iconClassName="text-xs" />
          <span className="truncate" title={series.title}>
            {series.title}
          </span>
          <span className="ms-auto shrink-0 font-semibold tabular-nums" style={{ color }}>
            {format(series.total)}
          </span>
        </figcaption>
      )}
      {hasValues ? (
        <ChartContainer config={config} className={cn("aspect-auto w-full", compact ? "h-44" : "h-64")}>
          {metric === "posts" ? (
            <BarChart data={data} margin={{ left: 4, right: 8, top: 8 }}>
              {axes}
              <Bar
                dataKey="value"
                fill="var(--color-value)"
                radius={[4, 4, 0, 0]}
                maxBarSize={28}
                isAnimationActive={false}
              />
            </BarChart>
          ) : (
            <AreaChart data={data} margin={{ left: 4, right: 8, top: 8 }}>
              {axes}
              <Area
                dataKey="value"
                type={followerMetric ? "stepAfter" : "monotone"}
                stroke="var(--color-value)"
                strokeWidth={2}
                fill="var(--color-value)"
                fillOpacity={0.12}
                connectNulls
                dot={data.length <= 31 || data.filter((point) => point.value !== null).length === 1 ? { r: 2 } : false}
                activeDot={{ r: 4 }}
                isAnimationActive={false}
              />
            </AreaChart>
          )}
        </ChartContainer>
      ) : (
        <div
          className={cn(
            "flex items-center justify-center rounded-xl border border-dashed border-border px-3 text-center text-sm text-muted-foreground",
            compact ? "h-44" : "h-64",
          )}>
          {copy("No data for this metric in the selected period yet.")}
        </div>
      )}
    </figure>
  );
}
