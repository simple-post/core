"use client";

import { useState } from "react";

import { Area, Bar, CartesianGrid, ComposedChart, Line, XAxis, YAxis } from "recharts";

import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { AnalyticsSummary } from "@/hooks/use-analytics";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { cn } from "@/lib/utils";

import { formatMetricValue, formatNumber, formatPercent, SERIES_COLOR } from "../format";
import { useAnalyticsLabels } from "../labels";

import { timelineRows, timelineSeries, type TimelineMetric, type TimelineView } from "./timeline-series";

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
  const { copy, locale } = useUiCopy();
  const labels = useAnalyticsLabels();
  const { granularity, timeZone } = summary.period;
  const followerMetric = metric === "followers";
  const label = followerMetric ? labels.accountMetric.followers : labels.metric[metric];
  const split = view !== "total";
  const bars = !split && metric === "posts";
  const [hiddenKeys, setHidden] = useState<string[]>([]);
  const series = timelineSeries(summary, metric, view).filter((line) => line.total !== null);
  // A filter or refresh may remove the only visible line.
  const hidden = series.every((line) => hiddenKeys.includes(line.key)) ? [] : hiddenKeys;
  const visibleCount = series.filter((line) => !hidden.includes(line.key)).length;
  const data = timelineRows(series);
  const hasValues = series.some((line) =>
    line.data.some((point) => (metric === "posts" ? Boolean(point.value) : point.value !== null)),
  );
  const config: ChartConfig = split
    ? Object.fromEntries(series.map((line) => [line.dataKey, { label: line.title, color: line.color }]))
    : { value: { label, theme: SERIES_COLOR } };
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
        cursor={bars ? { fillOpacity: 0.4 } : true}
        content={
          <ChartTooltipContent
            labelFormatter={(_, payload) => (payload?.[0]?.payload ? dateLabel(payload[0].payload.start) : "")}
            formatter={(value, name, item) => (
              <div className="flex w-full items-center justify-between gap-4">
                <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                  {split && <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: item.color }} />}
                  <span className="max-w-[40vw] truncate">{name}</span>
                </span>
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

  if (!hasValues) {
    return (
      <div className="flex h-64 items-center justify-center rounded-xl border border-dashed border-border px-3 text-center text-sm text-muted-foreground">
        {copy("No data for this metric in the selected period yet.")}
      </div>
    );
  }

  return (
    <figure className="min-w-0">
      {split && (
        <figcaption className="mb-4 flex flex-wrap gap-x-5 gap-y-1">
          {series.map((line) => {
            const visible = !hidden.includes(line.key);
            return (
              <button
                type="button"
                key={line.key}
                aria-pressed={visible}
                disabled={visible && visibleCount === 1}
                className={cn(
                  "flex max-w-full items-center gap-2 rounded py-1 text-xs enabled:cursor-pointer focus-visible:outline-ring",
                  visible ? "text-foreground" : "text-muted-foreground line-through",
                )}
                onClick={() => setHidden(visible ? [...hidden, line.key] : hidden.filter((key) => key !== line.key))}>
                <svg width="24" height="10" className="shrink-0" aria-hidden>
                  <line
                    x1="0"
                    x2="24"
                    y1="5"
                    y2="5"
                    stroke={visible ? line.color : "currentColor"}
                    strokeWidth="2.5"
                    strokeDasharray={line.dash}
                  />
                </svg>
                <span className="truncate" title={line.title}>
                  {line.title}
                </span>
                <span className="tabular-nums text-muted-foreground">{format(line.total)}</span>
              </button>
            );
          })}
        </figcaption>
      )}
      <ChartContainer config={config} className="aspect-auto h-64 w-full">
        <ComposedChart data={data} margin={{ left: 4, right: 8, top: 8 }}>
          {axes}
          {split ? (
            series.map((line) => (
              <Line
                key={line.key}
                dataKey={line.dataKey}
                name={line.title}
                hide={hidden.includes(line.key)}
                type={followerMetric ? "stepAfter" : "monotone"}
                stroke={line.color}
                strokeWidth={2}
                strokeDasharray={line.dash}
                connectNulls
                dot={
                  line.data.filter((point) => point.value !== null).length === 1 ? { r: 3, fill: line.color } : false
                }
                activeDot={{ r: 4 }}
                isAnimationActive={false}
              />
            ))
          ) : bars ? (
            <Bar
              name={label}
              dataKey="value"
              fill="var(--color-value)"
              radius={[4, 4, 0, 0]}
              maxBarSize={28}
              isAnimationActive={false}
            />
          ) : (
            <Area
              name={label}
              dataKey="value"
              type={followerMetric ? "stepAfter" : "monotone"}
              stroke="var(--color-value)"
              strokeWidth={2}
              fill="var(--color-value)"
              fillOpacity={0.12}
              connectNulls
              dot={
                data.length <= 31 || series[0].data.filter((point) => point.value !== null).length === 1
                  ? { r: 2 }
                  : false
              }
              activeDot={{ r: 4 }}
              isAnimationActive={false}
            />
          )}
        </ComposedChart>
      </ChartContainer>
    </figure>
  );
}
