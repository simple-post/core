import { useMemo, useState } from "react";

import { AnalyticsDashboard, readAnalyticsFilters } from "@/components/analytics/dashboard/analytics-dashboard";
import {
  AnalyticsTransport,
  type AnalyticsData,
  type AnalyticsFilters,
} from "@/components/analytics/dashboard/queries";
import type { PlatformSupport } from "@/lib/platform-support";
import type { AnalyticsSummary } from "@/lib/post-analytics/query";

import { appAnalyticsSummary, type AnalyticsAppDetails } from "./analytics-summary";
import { callTool } from "./host";

import type { App } from "@modelcontextprotocol/ext-apps";

type SectionProps = { app: App; workspaceId?: string; canManage: boolean };

function analyticsArguments({ workspace, platform, accountId, ...filters }: AnalyticsFilters) {
  return {
    ...filters,
    workspaceId: workspace,
    platforms: platform?.split(","),
    accountIds: accountId ? [accountId] : undefined,
    refresh: "none",
  };
}

export function WorkspaceAnalytics({ app, workspaceId, canManage }: SectionProps) {
  const [filters, setFilters] = useState(() => readAnalyticsFilters(new URLSearchParams()));
  const [support, setSupport] = useState<PlatformSupport>();
  const transport = useMemo<AnalyticsData>(
    () => ({
      summary: async (input) => {
        const result = await callTool<
          AnalyticsAppDetails & {
            summary: AnalyticsSummary;
            platformSupport?: PlatformSupport;
          }
        >(app, "get_analytics_summary", analyticsArguments(input));
        setSupport(result.platformSupport);
        return appAnalyticsSummary(result.summary, result);
      },
      posts: (input) => callTool(app, "list_post_analytics", analyticsArguments(input)),
      refresh: ({ workspace, ...input }) => callTool(app, "refresh_analytics", { ...input, workspaceId: workspace }),
    }),
    [app],
  );
  return (
    <AnalyticsTransport.Provider value={transport}>
      <AnalyticsDashboard
        embedded
        workspaceId={workspaceId}
        filters={filters}
        updateFilters={(update) =>
          setFilters((current) => ({ ...current, ...(typeof update === "function" ? update(current) : update) }))
        }
        readOnly={!canManage}
        platformSupport={support}
        returnHref={workspaceId ? `/analytics?workspace=${encodeURIComponent(workspaceId)}` : "/analytics"}
      />
    </AnalyticsTransport.Provider>
  );
}
