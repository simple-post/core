"use client";

import { type ReactNode } from "react";

import { QueryCache, QueryClient, QueryClientProvider as TanstackQueryClientProvider } from "@tanstack/react-query";

import { logClientError } from "@/lib/logger/client";
import { ApiResponseError } from "@/lib/utils/api-response-error";

function makeQueryClient() {
  const queryClient = new QueryClient({
    // Catch-all for query failures, which are not handled (or logged) at the
    // call site. Mutation errors are intentionally NOT logged here: every
    // mutation is awaited in a component try/catch that logs with curated,
    // non-sensitive context, so a MutationCache handler would only duplicate
    // those logs (and leak raw mutation variables). We log queryKey/hash only
    // — structural identifiers, never request values.
    queryCache: new QueryCache({
      onError: (error, query) => {
        // The API records expired sessions and the billing query rechecks sign-in.
        if (error instanceof ApiResponseError && error.status === 401 && query.queryKey[0] === queryKeys.billing[0])
          return;
        if (error instanceof ApiResponseError && error.status === 402) {
          // Access can expire while the dashboard is open. Ask the server for
          // fresh billing status so the gate can show the subscription CTA.
          // Do not infer inactive access from a quota denial or bypass billing.
          // The API already records the denial; it is not a client crash.
          if (query.queryKey[0] !== queryKeys.billing[0]) {
            void queryClient.invalidateQueries({ queryKey: queryKeys.billing });
          }
          return;
        }
        logClientError(error, "React Query request failed", {
          queryHash: query.queryHash,
          queryKey: query.queryKey,
        });
      },
    }),
    defaultOptions: {
      queries: {
        // With SSR, we usually want to set some default staleTime
        // above 0 to avoid refetching immediately on the client
        staleTime: 60 * 1000, // 1 minute
        refetchOnWindowFocus: false,
        retry: (failureCount, error) =>
          !(error instanceof ApiResponseError && [401, 402].includes(error.status)) && failureCount < 3,
      },
    },
  });
  return queryClient;
}

let browserQueryClient: QueryClient | undefined = undefined;

function getQueryClient() {
  if (typeof window === "undefined") {
    // Server: always make a new query client
    return makeQueryClient();
  } else {
    // Browser: make a new query client if we don't already have one
    // This is very important, so we don't re-make a new client if React
    // suspends during the initial render. This may not be needed if we
    // have a suspense boundary BELOW the creation of the query client
    if (!browserQueryClient) browserQueryClient = makeQueryClient();
    return browserQueryClient;
  }
}

export function QueryClientProvider({ children }: { children: ReactNode }) {
  // NOTE: Avoid useState when initializing the query client if you don't
  //       have a suspense boundary between this and the code that may
  //       suspend because React will throw away the client on the initial
  //       render if it suspends and there is no boundary
  const queryClient = getQueryClient();

  return <TanstackQueryClientProvider client={queryClient}>{children}</TanstackQueryClientProvider>;
}

// Export query keys for cache invalidation
export const queryKeys = {
  accounts: ["accounts"],
  billing: ["billing"],
  onboarding: ["onboarding"],
  repostSettings: ["repost-settings"],
  postingSlots: ["posting-slots"],
  posts: (type?: string) => (type ? ["posts", type] : ["posts"]),
  postCounts: ["posts", "counts"],
  // Category filter (BIGBANG) is part of the key only when set, so the keys of
  // everyone else are unchanged.
  postCountsFor: (category?: string | null) => (category ? ["posts", "counts", { category }] : ["posts", "counts"]),
  paginatedPosts: (type: string, page: number, limit: number, category?: string | null) => [
    "posts",
    type,
    category ? { page, limit, category } : { page, limit },
  ],
  calendarPosts: (from: string, to: string, category?: string | null) => [
    "posts",
    "calendar",
    category ? { from, to, category } : { from, to },
  ],
  post: (id: string) => ["posts", "detail", id],
  tiktokCreatorInfo: (accountId: string) => ["tiktok-creator-info", accountId],
  analytics: ["analytics"],
  postAnalytics: (id: string) => ["analytics", "post", id],
  analyticsSummary: (params: string) => ["analytics", "summary", params],
  analyticsPosts: (params: string) => ["analytics", "posts", params],
  accountAnalytics: ["analytics", "accounts"],
} as const;
