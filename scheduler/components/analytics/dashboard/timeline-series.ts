import { getPlatformName } from "@/components/visual/platforms";
import type { AnalyticsSummary, MetricTotals } from "@/lib/post-analytics/query";

import { SERIES_COLOR } from "../format";

import type { MetricKey } from "../labels";

export type TimelineMetric = Exclude<MetricKey, "publishedAt"> | "followers";
export type TimelineView = "total" | "byPlatform" | "byAccount";

// Use the platforms' accents on the dark dashboard, including light marks for monochrome brands.
const PLATFORM_COLORS: Record<string, string> = {
  facebook: "#3987ff",
  instagram: "#ed4899",
  tiktok: "#25f4ee",
  x: "#f5f5f5",
  threads: "#c4c4cc",
  youtube: "#ff3b41",
  bluesky: "#38bdf8",
  pinterest: "#f32750",
  linkedin: "#4b9ce7",
  telegram: "#34ace0",
  forem: "#e5e5e5",
};

function metricValue(metric: Exclude<TimelineMetric, "followers">, totals?: MetricTotals & { posts: number }) {
  if (metric === "posts") return totals?.posts ?? 0;
  if (metric === "engagements" || metric === "engagementRate") return totals?.[metric] ?? null;
  return totals?.metrics[metric] ?? null;
}

function followerDays(accounts: AnalyticsSummary["followers"], startDate: string) {
  const days = new Set<string>();
  for (const account of accounts) {
    if (account.baseline) days.add(startDate);
    for (const point of account.series) days.add(point.day);
  }
  return [...days].sort();
}

function followerData(accounts: AnalyticsSummary["followers"], days: string[]) {
  return days.map((day) => {
    const counts = accounts.map(
      (account) => account.series.findLast((point) => point.day <= day)?.followers ?? account.baseline?.followers,
    );
    return {
      start: Date.parse(day + "T00:00:00Z"),
      value: counts.some((count) => count !== undefined)
        ? counts.reduce<number>((sum, count) => sum + (count ?? 0), 0)
        : null,
    };
  });
}

type TimelineGroup = {
  key: string;
  platform?: string;
  title: string;
  totals?: MetricTotals & { posts: number };
};

function timelineGroups(summary: AnalyticsSummary, view: TimelineView): TimelineGroup[] {
  if (view === "total") return [{ key: "total", title: "", totals: summary.totals }];
  if (view === "byPlatform") {
    // A platform can have follower snapshots even when it had no publications.
    const totals = new Map(summary.byPlatform.map((group) => [group.platform, group]));
    const platforms = new Set([...totals.keys(), ...summary.followers.map((entry) => entry.platform)]);
    return [...platforms].map((platform) => ({
      key: platform,
      platform,
      title: getPlatformName(platform),
      totals: totals.get(platform),
    }));
  }
  return summary.byAccount.map((account) => {
    const name = account.username ? `@${account.username.replace(/^@/, "")}` : account.displayName;
    return {
      key: account.accountId,
      platform: account.platform,
      title: [getPlatformName(account.platform), name].filter(Boolean).join(" · "),
      totals: account,
    };
  });
}

export function timelineSeries(summary: AnalyticsSummary, metric: TimelineMetric, view: TimelineView) {
  // All lines share a date axis, even when accounts report followers on different days.
  const days = metric === "followers" ? followerDays(summary.followers, summary.period.start.slice(0, 10)) : [];
  const groups = timelineGroups(summary, view);
  // Assign styles by stable ID, regardless of the account ranking for this period.
  const counts = new Map<string, number>();
  const variants = new Map<string, number>();
  for (const { key, platform } of [...groups].sort((a, b) => a.key.localeCompare(b.key))) {
    if (!platform) continue;
    const variant = counts.get(platform) ?? 0;
    variants.set(key, variant);
    counts.set(platform, variant + 1);
  }
  return groups.map(({ key, platform, title, totals }, index) => {
    const variant = variants.get(key) ?? 0;
    const data: Array<{ start: string | number; value: number | null }> =
      metric === "followers"
        ? followerData(
            summary.followers.filter(
              (entry) =>
                view === "total" || (view === "byAccount" ? entry.accountId === key : entry.platform === platform),
            ),
            days,
          )
        : summary.timeline.map((bucket) => ({
            start: bucket.start,
            value: metricValue(metric, view === "total" ? bucket : bucket[view]?.[key]),
          }));
    return {
      key,
      platform,
      title,
      // Keep account IDs out of Recharts paths and CSS variables.
      dataKey: view === "total" ? "value" : `series${index}`,
      dash: variant === 0 ? undefined : `${variant * 3 + 1} 3`,
      color: platform ? (PLATFORM_COLORS[platform] ?? SERIES_COLOR.dark) : undefined,
      total: metric === "followers" ? (data.at(-1)?.value ?? null) : metricValue(metric, totals),
      data,
    };
  });
}

type TimelineSeries = ReturnType<typeof timelineSeries>[number];

export function timelineRows(series: TimelineSeries[]) {
  return (
    series[0]?.data.map(({ start }, index) => ({
      start,
      ...Object.fromEntries(series.map((line) => [line.dataKey, line.data[index].value])),
    })) ?? []
  );
}
