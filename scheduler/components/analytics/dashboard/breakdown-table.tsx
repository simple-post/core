"use client";

import { PlatformIconBadge } from "@/components/platform-icons";
import type { AnalyticsSummary } from "@/hooks/use-analytics";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { cn } from "@/lib/utils";

import { formatCompact, formatNumber, formatPercent } from "../format";
import { useAnalyticsLabels } from "../labels";

export function BreakdownTable({ accounts }: { accounts: AnalyticsSummary["byAccount"] }) {
  const { copy, locale } = useUiCopy();
  const { metric, accountMetric } = useAnalyticsLabels();

  const time = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  });
  if (accounts.length === 0)
    return <p className="py-3 text-sm text-muted-foreground">{copy("No connected accounts")}</p>;

  type Account = AnalyticsSummary["byAccount"][number];
  const columns = [
    { label: copy("Deliveries"), value: (a: Account) => formatCompact(a.posts, locale) },
    { label: metric.views, value: (a: Account) => formatCompact(a.metrics.views, locale) },
    { label: metric.engagements, value: (a: Account) => formatCompact(a.engagements, locale) },
    { label: metric.engagementRate, value: (a: Account) => formatPercent(a.engagementRate, locale, 2) },
    {
      label: accountMetric.followers,
      value: (a: Account) => formatCompact(a.followers, locale),
      title: (a: Account) => formatNumber(a.followers, locale),
    },
  ];
  return (
    <>
      <div className="@container overflow-x-auto">
        <table className="block w-full text-sm @min-[58rem]:table">
          <thead className="hidden border-b text-xs text-muted-foreground @min-[58rem]:table-header-group">
            <tr>
              <th className="pb-2 text-start font-medium">{copy("Account")}</th>
              <th className="px-2 pb-2 text-end font-medium">{copy("Best time")}</th>
              {columns.map(({ label }) => (
                <th key={label} className="px-2 pb-2 text-end font-medium">
                  {label}
                </th>
              ))}
              <th className="px-2 pb-2 text-end font-medium">{copy("Net change")}</th>
            </tr>
          </thead>
          <tbody className="block divide-y divide-border @min-[58rem]:table-row-group">
            {accounts.map((account) => (
              <tr
                key={account.accountId}
                className="grid grid-cols-2 @min-[19rem]:grid-cols-4 items-start gap-x-2 gap-y-3 py-4 first:pt-0 @min-[58rem]:table-row">
                <th scope="row" className="col-span-2 min-w-0 text-start font-medium @min-[58rem]:py-2">
                  <span className="flex items-center gap-2">
                    <PlatformIconBadge platform={account.platform} className="size-6" />
                    <span className="wrap-anywhere">{account.displayName || account.username || account.platform}</span>
                  </span>
                </th>
                <td className="col-span-2 text-end @min-[58rem]:px-2 @min-[58rem]:py-2">
                  <span className="block text-xs text-muted-foreground @min-[58rem]:hidden">{copy("Best time")}</span>
                  {account.bestTime ? (
                    <>
                      <span className="font-medium">
                        {time.format(new Date(Date.UTC(2024, 0, 1 + account.bestTime.weekday, account.bestTime.hour)))}
                      </span>
                      <div className="text-xs text-muted-foreground">
                        {copy("Based on {{count, number}} posts", { count: account.bestTime.posts })}
                      </div>
                    </>
                  ) : (
                    "—"
                  )}
                </td>
                {columns.map(({ label, value, title }) => (
                  <td
                    key={label}
                    title={title?.(account)}
                    className={cn(
                      "min-w-0 tabular-nums @min-[58rem]:px-2 @min-[58rem]:py-2 @min-[58rem]:text-end",
                      label !== accountMetric.followers && "self-end",
                    )}>
                    <span className="block text-[11px] leading-tight text-muted-foreground wrap-anywhere @min-[58rem]:hidden">
                      {label}
                    </span>
                    {value(account)}
                  </td>
                ))}
                <td className="min-w-0 tabular-nums @min-[19rem]:col-span-3 @min-[58rem]:px-2 @min-[58rem]:py-2 @min-[58rem]:text-end">
                  <span className="block text-[11px] leading-tight text-muted-foreground @min-[58rem]:hidden">
                    {copy("Net change")}
                  </span>
                  {formatCompact(account.followersChange, locale)}
                  {account.observedFollowers && (
                    <div className="flex flex-wrap gap-x-2 text-[11px] leading-tight text-muted-foreground @min-[58rem]:justify-end">
                      <span>
                        {copy("New (min.)")} {formatCompact(account.observedFollowers.increases, locale)}
                      </span>
                      <span>
                        {copy("Lost (min.)")} {formatCompact(account.observedFollowers.decreases, locale)}
                      </span>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {accounts.some((a) => a.observedFollowers) && (
        <p className="mt-3 text-xs text-muted-foreground">
          {copy(
            "New and lost are minimum changes between daily follower counts. People who follow and unfollow between checks can cancel each other out.",
          )}
        </p>
      )}
    </>
  );
}
