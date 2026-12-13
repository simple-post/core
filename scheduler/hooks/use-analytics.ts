"use client";

import { useEffect, useRef } from "react";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { AccountAnalyticsOverview, PostAnalyticsView } from "@/lib/post-analytics/query";
import { queryKeys } from "@/lib/query-client";
import { ApiResponseError } from "@/lib/utils/api-response-error";

export function toSearchParams(values: Record<string, string | number | boolean | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values))
    if (value !== undefined && value !== "") params.set(key, String(value));
  return params.toString();
}

export async function getAnalyticsJson<T>(url: string, fallback: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) throw new ApiResponseError(await response.json().catch(() => null), fallback, response.status);
  return (await response.json()) as T;
}

/** Analytics of one post; stale values are refreshed in the background after the cached ones render. */
export function usePostAnalytics(postId: string, options: { enabled?: boolean; readOnly?: boolean } = {}) {
  const enabled = options.enabled ?? true;
  const { copy } = useUiCopy();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: queryKeys.postAnalytics(postId),
    enabled: enabled && Boolean(postId),
    staleTime: 60_000,
    queryFn: async () =>
      getAnalyticsJson<{ analytics: PostAnalyticsView }>(
        `/api/dashboard/posts/${encodeURIComponent(postId)}/analytics?refresh=none`,
        copy("Failed to load analytics"),
      ).then((body) => body.analytics),
  });

  const refresh = useMutation({
    mutationFn: async (force: boolean) =>
      getAnalyticsJson<{ analytics: PostAnalyticsView }>(
        `/api/dashboard/posts/${encodeURIComponent(postId)}/analytics?refresh=${force ? "force" : "auto"}`,
        copy("Failed to refresh analytics"),
      ).then((body) => body.analytics),
    onSuccess: (analytics) => {
      queryClient.setQueryData(queryKeys.postAnalytics(postId), analytics);
      void queryClient.invalidateQueries({ queryKey: ["analytics", "summary"] });
    },
  });

  // Opening a post fetches fresh numbers once when the cached ones are stale.
  const autoRefreshed = useRef<string | null>(null);
  useEffect(() => {
    if (options.readOnly || !query.data?.isStale || autoRefreshed.current === postId || refresh.isPending) return;
    autoRefreshed.current = postId;
    refresh.mutate(false);
  }, [options.readOnly, postId, query.data?.isStale, refresh]);

  return { ...query, refresh };
}

export function useAccountAnalytics() {
  const { copy } = useUiCopy();
  return useQuery({
    queryKey: queryKeys.accountAnalytics,
    staleTime: 60_000,
    queryFn: async () =>
      getAnalyticsJson<{ accounts: AccountAnalyticsOverview[] }>(
        "/api/dashboard/analytics/accounts",
        copy("Failed to load analytics"),
      ).then((body) => body.accounts),
  });
}

export {
  type AccountAnalyticsOverview,
  type AnalyticsSummary,
  type PostAnalyticsView,
  type PostSummaryItem,
  type SortableMetric,
  type SummaryMode,
} from "@/lib/post-analytics/query";
