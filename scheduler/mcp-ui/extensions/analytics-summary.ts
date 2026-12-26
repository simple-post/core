import type { AnalyticsSummary } from "@/lib/post-analytics/query";

export type AnalyticsAppDetails = {
  accountChoices?: AnalyticsSummary["accountChoices"];
  accountInsights?: Pick<AnalyticsSummary["byAccount"][number], "accountId" | "bestTime" | "observedFollowers">[];
};

// App-only fields travel outside the structured result for older MCP clients.
export function appAnalyticsSummary(
  summary: AnalyticsSummary,
  { accountChoices, accountInsights }: AnalyticsAppDetails,
): AnalyticsSummary {
  const insights = new Map(accountInsights?.map((row) => [row.accountId, row]));
  return {
    ...summary,
    accountChoices,
    byAccount: summary.byAccount.map((row) => ({ ...row, ...insights.get(row.accountId) })),
  };
}
