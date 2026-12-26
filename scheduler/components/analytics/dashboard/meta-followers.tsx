import { useQuery } from "@tanstack/react-query";
import { Info } from "lucide-react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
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
    <section
      aria-label={copy("Follower activity")}
      className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
      {isPending ? (
        <span role="status">{copy("Loading…")}</span>
      ) : data?.status === "ok" ? (
        <>
          <span>
            {copy("New followers")}{" "}
            <span className="font-medium tabular-nums text-foreground/80">{formatNumber(data.gained, locale)}</span>
          </span>
          <span aria-hidden="true">·</span>
          <span className="inline-flex items-center gap-1">
            {copy("Lost followers")}{" "}
            <span className="font-medium tabular-nums text-foreground/80">{formatNumber(data.lost, locale)}</span>
            <Popover>
              <PopoverTrigger
                aria-label={copy("Follower activity")}
                className="inline-flex size-6 items-center justify-center rounded-full hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
                <Info className="size-3.5" aria-hidden="true" />
              </PopoverTrigger>
              <PopoverContent className="space-y-1 p-3 text-xs" aria-label={copy("Follower activity")}>
                <p>
                  {data.platform === "facebook" ? (
                    <>Facebook · {copy("Sum of daily estimates")}</>
                  ) : (
                    copy("Reported by Instagram")
                  )}
                </p>
                <p className="text-muted-foreground">
                  {data.start} – {data.end} · {copy("Pacific time")}
                </p>
              </PopoverContent>
            </Popover>
          </span>
        </>
      ) : (
        <span>
          {copy("Follower activity")} · {messages[data?.status ?? "error"]}
        </span>
      )}
    </section>
  );
}
