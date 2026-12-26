"use client";

import { useCallback, useMemo } from "react";

import { usePathname, useSearchParams } from "next/navigation";

import { getAnalyticsJson, toSearchParams } from "@/hooks/use-analytics";
import { useWorkspaceReadOnly } from "@/hooks/use-billing";
import { useFeatures } from "@/hooks/use-features";
import { usePlatformSupport } from "@/hooks/use-platform-support";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { AnalyticsSummary } from "@/lib/post-analytics/query";
import { ApiResponseError } from "@/lib/utils/api-response-error";

import { AnalyticsDashboard, readAnalyticsFilters, type ChangeAnalyticsFilters } from "./analytics-dashboard";
import { MetaFollowers } from "./meta-followers";
import { AnalyticsTransport, type AnalyticsData } from "./queries";
import { YouTubeChannelAnalytics } from "./youtube-channel-analytics";

export function WebAnalyticsDashboard({
  workspaceId,
  canManage,
  canEdit,
}: {
  workspaceId?: string;
  canManage: boolean;
  canEdit: boolean;
}) {
  const { copy } = useUiCopy();
  const { hasFeature } = useFeatures();
  const transport = useMemo<AnalyticsData>(
    () => ({
      summary: async (filters) => {
        const params = toSearchParams({ ...filters, refresh: "none" });
        const { summary } = await getAnalyticsJson<{ summary: AnalyticsSummary }>(
          `/api/dashboard/analytics/summary?${params}`,
          copy("Failed to load analytics"),
        );
        return summary;
      },
      posts: (filters) =>
        getAnalyticsJson(
          `/api/dashboard/analytics/posts?${toSearchParams({ ...filters, refresh: "none" })}`,
          copy("Failed to load analytics"),
        ),
      refresh: async (body) => {
        const path = body.workspace
          ? `/api/dashboard/analytics/refresh?workspace=${encodeURIComponent(body.workspace)}`
          : "/api/dashboard/analytics/refresh";
        const response = await fetch(path, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (!response.ok)
          throw new ApiResponseError(
            await response.json().catch(() => null),
            copy("Failed to refresh analytics"),
            response.status,
          );
        return response.json();
      },
    }),
    [copy],
  );
  const { data: platformSupport } = usePlatformSupport("analytics", workspaceId);
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const readOnly = useWorkspaceReadOnly() || !canManage;
  const filters = useMemo(() => readAnalyticsFilters(new URLSearchParams(searchParams?.toString())), [searchParams]);
  const updateFilters = useCallback<ChangeAnalyticsFilters>(
    (update) => {
      const current = readAnalyticsFilters(new URLSearchParams(window.location.search));
      const merged = { ...current, ...(typeof update === "function" ? update(current) : update) };
      const params = new URLSearchParams();
      if (workspaceId) params.set("workspace", workspaceId);
      if (merged.period !== "last_30d") params.set("period", merged.period);
      if (merged.period === "custom" && merged.from) params.set("from", merged.from);
      if (merged.period === "custom" && merged.to) params.set("to", merged.to);
      if (merged.platforms.length > 0) params.set("platform", [...merged.platforms].sort().join(","));
      if (merged.accountId) params.set("accountId", merged.accountId);
      if (merged.postType) params.set("postType", merged.postType);
      if (merged.metric) {
        params.set("metric", merged.metric);
        params.set("minimum", String(merged.minimum ?? 1));
      }
      window.history.replaceState(null, "", params.size > 0 ? `${pathname}?${params}` : pathname);
    },
    [pathname, workspaceId],
  );
  return (
    <AnalyticsTransport.Provider value={transport}>
      <AnalyticsDashboard
        canRecycle={canEdit && hasFeature("BIGBANG")}
        workspaceId={workspaceId}
        readOnly={readOnly}
        filters={filters}
        platformSupport={platformSupport}
        updateFilters={updateFilters}
        renderMetaFollowers={(filters) => <MetaFollowers filters={filters} />}
        renderChannelAnalytics={({ workspace, period, from, to, accountId }) => (
          <YouTubeChannelAnalytics filters={{ workspace, period, from, to, accountId }} />
        )}
        returnHref={`${pathname}${searchParams?.size ? `?${searchParams}` : ""}`}
      />
    </AnalyticsTransport.Provider>
  );
}
