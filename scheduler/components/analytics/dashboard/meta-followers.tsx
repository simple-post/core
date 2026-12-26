import { useQuery } from "@tanstack/react-query";

import { getAnalyticsJson, toSearchParams } from "@/hooks/use-analytics";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { MetaFollowerReport } from "@/lib/post-analytics/meta-followers";

import { formatNumber } from "../format";

import type { AnalyticsFilters } from "./queries";

export function MetaFollowers({ filters }: { filters: AnalyticsFilters }) {
  const { copy, locale } = useUiCopy();
  const { workspace, period, from, to, accountId } = filters;
  const params = toSearchParams({ workspace, period, from, to, accountId });
  const {
    data: report,
    isPending,
    isError,
  } = useQuery({
    queryKey: ["analytics", "followers", params],
    queryFn: () =>
      getAnalyticsJson<MetaFollowerReport>(
        `/api/dashboard/analytics/followers?${params}`,
        copy("Failed to load analytics"),
      ),
    staleTime: 300_000,
    retry: false,
  });
  const messages = {
    range: copy("No follower breakdown available. Try up to 30 completed days."),
    unavailable: copy("Not available"),
    permission: copy("Permission required"),
    reconnect: copy("Reconnect this account before trying again."),
    error: copy("Analytics could not be loaded. Please try again."),
    empty: copy("No data for this metric in the selected period yet."),
  };
  const data = isError ? undefined : report;
  return (
    <section className="space-y-2 rounded-2xl border border-border bg-card p-5">
      <h2 className="text-sm font-semibold">
        {copy("Follower activity")} ·{" "}
        {data?.platform === "facebook" ? "Facebook" : data?.platform === "instagram" ? "Instagram" : "Meta"}
      </h2>
      {isPending ? (
        <span role="status">{copy("Loading…")}</span>
      ) : data?.status === "ok" ? (
        <>
          <dl className="grid grid-cols-2 gap-3">
            <div>
              <dt className="text-sm text-muted-foreground">{copy("New followers")}</dt>
              <dd className="text-xl tabular-nums">{formatNumber(data.gained, locale)}</dd>
            </div>
            <div>
              <dt className="text-sm text-muted-foreground">{copy("Lost followers")}</dt>
              <dd className="text-xl tabular-nums">{formatNumber(data.lost, locale)}</dd>
            </div>
          </dl>
          <p className="text-xs text-muted-foreground">
            {data.start} – {data.end} · {copy("Pacific time")} ·{" "}
            {data.platform === "facebook" ? copy("Sum of daily estimates") : copy("Reported by Instagram")}
          </p>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">{messages[data?.status ?? "error"]}</p>
      )}
    </section>
  );
}
