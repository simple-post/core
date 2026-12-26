"use client";

import { createContext, useContext } from "react";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type { PublicationFilters } from "@/lib/post-analytics/filters";
import type { AnalyticsGranularity, AnalyticsPeriod } from "@/lib/post-analytics/periods";
import type { AnalyticsSummary, PostSummaryItem, SortableMetric, SummaryMode } from "@/lib/post-analytics/query";
import { queryKeys } from "@/lib/query-client";

export interface AnalyticsFilters extends PublicationFilters {
  workspace?: string;
  period: AnalyticsPeriod;
  from?: string;
  to?: string;
  timeZone?: string;
  granularity?: AnalyticsGranularity;
  platform?: string;
  accountId?: string;
  mode?: SummaryMode;
}

type SummaryFilters = AnalyticsFilters & { topSortBy?: SortableMetric; topLimit?: number };
type PostsFilters = AnalyticsFilters & {
  sortBy?: SortableMetric;
  order?: "asc" | "desc";
  page?: number;
  limit?: number;
};
type AnalyticsPosts = {
  posts: PostSummaryItem[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
};
type RefreshFilters = {
  workspace?: string;
  period?: AnalyticsPeriod;
  from?: string;
  to?: string;
  timeZone?: string;
  mode?: SummaryMode;
  platforms?: string[];
  accountIds?: string[];
  force?: boolean;
};

export const AnalyticsTransport = createContext<AnalyticsData | null>(null);

export type AnalyticsData = {
  summary: (filters: SummaryFilters) => Promise<AnalyticsSummary>;
  posts: (filters: PostsFilters) => Promise<AnalyticsPosts>;
  refresh: (filters: RefreshFilters) => Promise<RefreshAnalyticsResult>;
};

export interface RefreshAnalyticsResult {
  posts: { refreshed: number; succeeded: number; failed: number; skipped: number };
  accounts: number;
}

function useAnalyticsTransport() {
  const transport = useContext(AnalyticsTransport);
  if (!transport) throw new Error("Analytics transport is required.");
  return transport;
}

export function useAnalyticsSummary(filters: SummaryFilters, enabled = true) {
  const transport = useAnalyticsTransport();
  return useQuery({
    queryKey: queryKeys.analyticsSummary(JSON.stringify(filters)),
    queryFn: () => transport.summary(filters),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
}

export function useAnalyticsPosts(filters: PostsFilters) {
  const transport = useAnalyticsTransport();
  return useQuery({
    queryKey: queryKeys.analyticsPosts(JSON.stringify(filters)),
    queryFn: () => transport.posts(filters),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
}

export function useRefreshAnalytics() {
  const transport = useAnalyticsTransport();
  const client = useQueryClient();
  return useMutation({
    mutationFn: transport.refresh,
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.analytics }),
  });
}
