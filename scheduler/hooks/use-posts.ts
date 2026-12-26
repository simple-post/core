"use client";
import { useQuery, keepPreviousData } from "@tanstack/react-query";

import type { SourceCopy } from "@/lib/i18n/source-copy";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { queryKeys } from "@/lib/query-client";
import { ApiResponseError } from "@/lib/utils/api-response-error";
import type { SocialPost } from "@/types";

export interface PaginationInfo {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
}

type RawSocialPost = Omit<
  SocialPost,
  "scheduledFor" | "createdAt" | "publishedAt" | "updatedAt" | "accountSchedules"
> & {
  accountSchedules?: Array<{ accountId: string; scheduledFor: string }>;
  updatedAt?: string;
  scheduledFor?: string | null;
  createdAt: string;
  publishedAt?: string | null;
};

interface PostsResponse {
  posts: RawSocialPost[];
  pagination?: PaginationInfo;
}

export interface PaginatedPostsResult {
  posts: SocialPost[];
  pagination: PaginationInfo;
}

export interface PostCountsResult {
  counts: {
    drafts: number;
    failed: number;
    past: number;
    scheduled: number;
  };
  latestFailedAt: string | null;
}

function parsePost(post: RawSocialPost): SocialPost {
  const { accountSchedules, ...rest } = post;
  return {
    ...rest,
    updatedAt: post.updatedAt ? new Date(post.updatedAt) : undefined,
    scheduledFor: post.scheduledFor ? new Date(post.scheduledFor) : null,
    createdAt: new Date(post.createdAt),
    publishedAt: post.publishedAt ? new Date(post.publishedAt) : undefined,
    ...(accountSchedules
      ? {
          accountSchedules: accountSchedules.map((schedule) => ({
            accountId: schedule.accountId,
            scheduledFor: new Date(schedule.scheduledFor),
          })),
        }
      : {}),
  };
}

/** `&category=<id>|none` for the BIGBANG category filter; empty without a filter. */
function categoryQuery(category?: string | null): string {
  return category ? `&category=${encodeURIComponent(category)}` : "";
}

export type PostsListType = "drafts" | "scheduled" | "past" | "failed";

async function fetchPaginatedPosts(
  type: PostsListType,
  page: number,
  limit: number,
  copy: SourceCopy,
  category?: string | null,
): Promise<PaginatedPostsResult> {
  const postsPath = type === "past" ? "/api/dashboard/posts" : "/api/v1/posts";
  const url = `${postsPath}?type=${type}&page=${page}&limit=${limit}${categoryQuery(category)}`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new ApiResponseError(await response.json().catch(() => null), copy("Failed to fetch posts"), response.status);
  }
  const data: PostsResponse = await response.json();
  return {
    posts: (data.posts || []).map((post) => parsePost(post)),
    pagination: data.pagination || {
      page,
      limit,
      total: data.posts?.length || 0,
      totalPages: 1,
      hasNextPage: false,
      hasPreviousPage: false,
    },
  };
}

async function fetchCalendarPosts(from: Date, to: Date, copy: SourceCopy, category?: string | null) {
  const params = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() });
  if (category) params.set("category", category);
  const response = await fetch(`/api/v1/posts/calendar?${params.toString()}`);
  if (!response.ok) {
    throw new ApiResponseError(
      await response.json().catch(() => null),
      copy("Failed to fetch calendar posts"),
      response.status,
    );
  }
  const data: PostsResponse & {
    threadsSchedules?: Array<{ id: string; message: string; scheduledFor: string; handle: string; threadsUrl: string }>;
  } = await response.json();
  return [
    ...(data.posts ?? []).map((post) => parsePost(post)),
    ...(data.threadsSchedules ?? []).map((marker) => ({
      id: marker.id,
      message: marker.message,
      status: "external",
      scheduledFor: new Date(marker.scheduledFor),
      threadsSchedule: { handle: marker.handle, url: marker.threadsUrl },
    })),
  ];
}

async function fetchPost(id: string, copy: SourceCopy): Promise<SocialPost | null> {
  const response = await fetch(`/api/v1/posts/${id}`);
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new ApiResponseError(await response.json().catch(() => null), copy("Failed to fetch post"), response.status);
  }
  const data: { post: RawSocialPost } = await response.json();
  return data.post ? parsePost(data.post) : null;
}

async function fetchPostCounts(copy: SourceCopy, category?: string | null): Promise<PostCountsResult> {
  const response = await fetch(`/api/v1/posts?type=counts${categoryQuery(category)}`);
  if (!response.ok) {
    throw new ApiResponseError(
      await response.json().catch(() => null),
      copy("Failed to fetch post counts"),
      response.status,
    );
  }
  return (await response.json()) as PostCountsResult;
}

export function usePaginatedPosts(type: PostsListType, page: number = 1, limit: number = 25, category?: string | null) {
  const { copy } = useUiCopy();
  return useQuery({
    queryKey: queryKeys.paginatedPosts(type, page, limit, category),
    queryFn: () => fetchPaginatedPosts(type, page, limit, copy, category),
    placeholderData: keepPreviousData,
  });
}

export function usePostCounts(category?: string | null) {
  const { copy } = useUiCopy();
  return useQuery({
    queryKey: queryKeys.postCountsFor(category),
    queryFn: () => fetchPostCounts(copy, category),
    // Only a category filter switches between cached counts; everyone else keeps the original behaviour.
    placeholderData: category ? keepPreviousData : undefined,
    // A billing denial is terminal until access changes. SubscriptionGate
    // rechecks billing and replaces this dashboard with the subscribe screen.
    refetchInterval: (query) =>
      query.state.error instanceof ApiResponseError && query.state.error.status === 402 ? false : 30_000,
  });
}

export function useCalendarPosts(from: Date, to: Date, category?: string | null) {
  const { copy } = useUiCopy();
  return useQuery({
    queryKey: queryKeys.calendarPosts(from.toISOString(), to.toISOString(), category),
    queryFn: () => fetchCalendarPosts(from, to, copy, category),
    placeholderData: keepPreviousData,
  });
}

/** How long after its time a scheduled post is still expected to start any moment. */
const DUE_WINDOW_MS = 15 * 60_000;

/** Poll while a post is publishing, and wake up when a scheduled one becomes due. */
export function livePostInterval(post: SocialPost | null | undefined, now = Date.now()): number | false {
  if (post?.status === "pending") return 3000;
  if (post?.status === "failed" && post.needsReconciliation) return 30_000;
  if (post?.status !== "scheduled" || !post.scheduledFor || post.category?.paused) return false;
  const wait = post.scheduledFor.getTime() - now;
  if (wait <= -DUE_WINDOW_MS) return false;
  // Long timers overflow in browsers; an hourly check is enough for far-off posts.
  return Math.min(Math.max(wait, 5000), 60 * 60_000);
}

/** `live` keeps a post page current while it publishes. Editors leave it off so typing is not interrupted. */
export function usePost(id: string, { live = false }: { live?: boolean } = {}) {
  const { copy } = useUiCopy();
  return useQuery({
    queryKey: queryKeys.post(id),
    queryFn: () => fetchPost(id, copy),
    enabled: !!id,
    refetchInterval: live ? (query) => livePostInterval(query.state.data) : false,
  });
}
