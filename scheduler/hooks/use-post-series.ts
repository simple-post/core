"use client";

import { Feature } from "@prisma/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useFeatures } from "@/hooks/use-features";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { PostSeries } from "@/lib/posting/post-series";
import { ApiResponseError } from "@/lib/utils/api-response-error";

/** The repeating series a scheduled post belongs to, with the other posts that are still to come. */
export function usePostSeries(post?: { id: string; status: string } | null) {
  const enabled = useFeatures().hasFeature(Feature.BIGBANG) && post?.status === "scheduled";
  const { data } = useQuery({
    // Under "posts", so every change to a post refreshes it.
    queryKey: ["posts", "series"],
    enabled,
    queryFn: async (): Promise<PostSeries[]> => {
      const response = await fetch("/api/dashboard/post-series");
      if (!response.ok) throw new Error("Series unavailable");
      const { series } = await response.json();
      return series;
    },
  });
  const series = enabled ? data?.find((entry) => entry.posts.some((item) => item.id === post?.id)) : undefined;
  return series ? { total: series.posts.length, others: series.posts.length - 1, continues: series.continues } : null;
}

export function useDeletePostSeries() {
  const { copy } = useUiCopy();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (postId: string) => {
      const response = await fetch(`/api/dashboard/post-series?post=${encodeURIComponent(postId)}`, {
        method: "DELETE",
      });
      if (!response.ok)
        throw new ApiResponseError(
          await response.json().catch(() => null),
          copy("Failed to delete post. Please try again."),
          response.status,
        );
      return (await response.json()) as { deleted: number };
    },
    // A partial failure still removed some posts.
    onSettled: () => {
      for (const key of ["posts", "posting-slots", "categories"]) void client.invalidateQueries({ queryKey: [key] });
    },
  });
}
