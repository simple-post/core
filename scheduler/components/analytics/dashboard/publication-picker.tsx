import { getPlatformName } from "@/components/visual/platforms";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { METRIC_FILTERS, POST_TYPES } from "@/lib/post-analytics/filters";
import type { AnalyticsSummary } from "@/lib/post-analytics/query";

import { useAnalyticsLabels } from "../labels";

import type { ChangeAnalyticsFilters } from "./analytics-dashboard";
import type { DashboardFilters } from "./filters-bar";

export function PublicationPicker({
  accounts,
  filters,
  update,
}: {
  accounts: NonNullable<AnalyticsSummary["accountChoices"]>;
  filters: DashboardFilters;
  update: ChangeAnalyticsFilters;
}) {
  const { copy } = useUiCopy();
  const labels = useAnalyticsLabels();
  const types = {
    text: copy("Text only"),
    image: copy("Image"),
    video: copy("Video"),
    document: copy("Document"),
    carousel: copy("Carousel"),
    thread: copy("Thread"),
  };
  const options = accounts.filter((a) => filters.platforms.length === 0 || filters.platforms.includes(a.platform));
  const style = "h-9 max-w-full rounded-lg border border-border bg-card px-3 text-sm text-foreground";
  return (
    <div className="my-3 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label={copy("Account")}
          className={style}
          value={filters.accountId ?? ""}
          onChange={(e) => update({ accountId: e.target.value || undefined })}>
          <option value="">{copy("All accounts")}</option>
          {filters.accountId && !options.some((a) => a.accountId === filters.accountId) && (
            <option value={filters.accountId}>{copy("Selected account")}</option>
          )}
          {options.map((a) => (
            <option key={a.accountId} value={a.accountId}>
              {getPlatformName(a.platform)} · {a.username || a.displayName || a.accountId}
            </option>
          ))}
        </select>
        <select
          aria-label={copy("Post type")}
          className={style}
          value={filters.postType ?? ""}
          onChange={(e) => update({ postType: POST_TYPES.find((type) => type === e.target.value) })}>
          <option value="">{copy("All post types")}</option>
          {POST_TYPES.map((type) => (
            <option key={type} value={type}>
              {types[type]}
            </option>
          ))}
        </select>
        <select
          aria-label={copy("Metric")}
          className={style}
          value={filters.metric ?? ""}
          onChange={(e) => update({ metric: METRIC_FILTERS.find((key) => key === e.target.value), minimum: 1 })}>
          <option value="">{copy("All metrics")}</option>
          {METRIC_FILTERS.map((key) => (
            <option key={key} value={key}>
              {labels.metric[key]}
            </option>
          ))}
        </select>
        {filters.metric && (
          <label className="flex items-center gap-2 text-sm">
            {copy("At least")}
            <input
              type="number"
              min={0}
              step={1}
              className={style + " w-24"}
              key={filters.metric + "-" + filters.minimum}
              defaultValue={filters.minimum ?? 1}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
              onBlur={(e) => {
                const value = e.target.valueAsNumber;
                if (Number.isSafeInteger(value) && value >= 0) update({ minimum: value });
                else e.target.value = String(filters.minimum ?? 1);
              }}
            />
          </label>
        )}
        {(filters.postType || filters.metric || filters.accountId) && (
          <button
            type="button"
            className="text-sm text-primary hover:underline"
            onClick={() =>
              update({ accountId: undefined, metric: undefined, minimum: undefined, postType: undefined })
            }>
            {copy("Clear filters")}
          </button>
        )}
      </div>
      {(filters.metric || filters.postType) && (
        <p className="text-xs text-muted-foreground">
          {copy("Post filters apply to each published copy. Follower totals cover the entire account.")}
        </p>
      )}
    </div>
  );
}
