"use client";
// Client hooks for BIGBANG scheduling: scoped posting slots (per workspace,
// platform and category), post categories and the server-side "next slot"
// computation. Only call these when the user has Feature.BIGBANG; the
// endpoints return 403 otherwise.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type { CategoryColor, PostCategoryWithCounts } from "@/lib/categories/constants";
import type { SourceCopy } from "@/lib/i18n/source-copy";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { PostingSlotConfig } from "@/lib/posting-slots/occurrences";
import { ApiResponseError } from "@/lib/utils/api-response-error";

export type SlotSource = "category_platform" | "category" | "platform" | "general";

export interface PostingSlotScopeConfig {
  platform: string | null;
  categoryId: string | null;
  slots: PostingSlotConfig[];
}

export interface ScopedPostingSlots {
  /** Personal/workspace general slots (all platforms, no category). */
  slots: PostingSlotConfig[];
  /** Every non-empty scope, including the general one. */
  scopes: PostingSlotScopeConfig[];
}

export interface NextSlotsResponse {
  timeZone: string;
  staggered: boolean;
  accounts: { accountId: string; platform: string; scheduledFor: string; source: SlotSource }[];
  platforms: { platform: string; scheduledFor: string; source: SlotSource }[];
}

// All keys start with the legacy ["posting-slots"] / ["categories"] roots so a
// single invalidation refreshes every scope.
export const schedulingKeys = {
  scopedSlots: (workspaceId: string | null) => ["posting-slots", "scoped", workspaceId ?? "personal"] as const,
  nextSlots: (params: Record<string, string>) => ["posting-slots", "next", params] as const,
  categories: (workspaceId: string | null) => ["categories", workspaceId ?? "personal"] as const,
};

function withWorkspace(path: string, workspaceId: string | null, params?: URLSearchParams): string {
  const search = new URLSearchParams(params);
  if (workspaceId) search.set("workspace", workspaceId);
  const query = search.toString();
  return query ? `${path}?${query}` : path;
}

async function readJson<T>(response: Response, fallback: string): Promise<T> {
  if (!response.ok) {
    throw new ApiResponseError(await response.json().catch(() => null), fallback, response.status);
  }
  return (await response.json()) as T;
}

async function sendJson<T>(url: string, method: string, body: unknown, fallback: string): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return readJson<T>(response, fallback);
}

// ---------------------------------------------------------------------------
// Scoped posting slots

export function useScopedPostingSlots(workspaceId: string | null, enabled = true) {
  const { copy } = useUiCopy();
  return useQuery({
    queryKey: schedulingKeys.scopedSlots(workspaceId),
    enabled,
    queryFn: async () => {
      const data = await readJson<{ slots: PostingSlotConfig[]; scopes?: PostingSlotScopeConfig[] }>(
        await fetch(withWorkspace("/api/v1/posting-slots", workspaceId)),
        copy("Failed to fetch posting slots"),
      );
      return { slots: data.slots, scopes: data.scopes ?? [] } satisfies ScopedPostingSlots;
    },
  });
}

export interface UpdateScopedSlotsInput {
  workspaceId: string | null;
  platform?: string | null;
  categoryId?: string | null;
  slots: PostingSlotConfig[];
}

export function useUpdateScopedPostingSlots() {
  const { copy } = useUiCopy();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ workspaceId, platform, categoryId, slots }: UpdateScopedSlotsInput) =>
      sendJson<{ slots: PostingSlotConfig[] }>(
        withWorkspace("/api/v1/posting-slots", workspaceId),
        "PUT",
        { slots, ...(platform ? { platform } : {}), ...(categoryId ? { categoryId } : {}) },
        copy("Failed to update posting slots"),
      ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["posting-slots"] }),
  });
}

/** Resolve a post's effective slots for one platform (mirrors the server order). */
export function resolveEffectiveSlotsClient(
  scopes: PostingSlotScopeConfig[],
  categoryId: string | null,
  platform: string | null,
): { slots: PostingSlotConfig[]; source: SlotSource } | null {
  const find = (category: string | null, plat: string | null) =>
    scopes.find(
      (scope) =>
        scope.categoryId === category &&
        scope.platform === plat &&
        scope.slots.some((slot) => slot.weekdays.length > 0),
    );
  const order: [string | null, string | null, SlotSource][] = [
    ...(categoryId
      ? ([
          ...(platform ? [[categoryId, platform, "category_platform"] as [string, string, SlotSource]] : []),
          [categoryId, null, "category"],
        ] as [string | null, string | null, SlotSource][])
      : []),
    ...(platform ? ([[null, platform, "platform"]] as [string | null, string | null, SlotSource][]) : []),
    [null, null, "general"],
  ];
  for (const [category, plat, source] of order) {
    const scope = find(category, plat);
    if (scope) return { slots: scope.slots, source };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Next slot per platform

export interface NextSlotsParams {
  accountIds: string[];
  categoryId?: string | null;
  workspaceId?: string | null;
  excludePostId?: string | null;
  timeZone?: string;
}

export async function fetchNextSlots(params: NextSlotsParams, copy: SourceCopy): Promise<NextSlotsResponse> {
  const search = new URLSearchParams();
  search.set("accountIds", params.accountIds.join(","));
  if (params.categoryId) search.set("categoryId", params.categoryId);
  if (params.excludePostId) search.set("excludePostId", params.excludePostId);
  search.set("timeZone", params.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
  return readJson<NextSlotsResponse>(
    await fetch(withWorkspace("/api/v1/posting-slots/next", params.workspaceId ?? null, search)),
    copy("Failed to find the next posting slot"),
  );
}

export function useNextSlots(params: NextSlotsParams, enabled = true) {
  const { copy } = useUiCopy();
  const key: Record<string, string> = {
    accountIds: [...params.accountIds].sort().join(","),
    categoryId: params.categoryId ?? "",
    workspaceId: params.workspaceId ?? "",
    excludePostId: params.excludePostId ?? "",
  };
  return useQuery({
    queryKey: schedulingKeys.nextSlots(key),
    enabled: enabled && params.accountIds.length > 0,
    queryFn: () => fetchNextSlots(params, copy),
    staleTime: 30_000,
  });
}

// ---------------------------------------------------------------------------
// Categories

export function useCategories(workspaceId: string | null, enabled = true) {
  const { copy } = useUiCopy();
  return useQuery({
    queryKey: schedulingKeys.categories(workspaceId),
    enabled,
    queryFn: async () => {
      const data = await readJson<{ categories: PostCategoryWithCounts[] }>(
        await fetch(withWorkspace("/api/v1/categories", workspaceId)),
        copy("Failed to fetch categories"),
      );
      return data.categories;
    },
  });
}

export interface CategoryInput {
  name?: string;
  color?: CategoryColor;
  position?: number;
}

export function useCategoryMutations(workspaceId: string | null) {
  const { copy } = useUiCopy();
  const queryClient = useQueryClient();
  const invalidate = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["categories"] }),
      queryClient.invalidateQueries({ queryKey: ["posting-slots"] }),
      queryClient.invalidateQueries({ queryKey: ["posts"] }),
    ]);

  const create = useMutation({
    mutationFn: (input: CategoryInput & { name: string }) =>
      sendJson(withWorkspace("/api/v1/categories", workspaceId), "POST", input, copy("Failed to create category")),
    onSuccess: invalidate,
  });
  const update = useMutation({
    mutationFn: ({ id, ...input }: CategoryInput & { id: string }) =>
      sendJson(
        withWorkspace(`/api/v1/categories/${encodeURIComponent(id)}`, workspaceId),
        "PATCH",
        input,
        copy("Failed to update category"),
      ),
    onSuccess: invalidate,
  });
  const remove = useMutation({
    mutationFn: (id: string) =>
      sendJson(
        withWorkspace(`/api/v1/categories/${encodeURIComponent(id)}`, workspaceId),
        "DELETE",
        undefined,
        copy("Failed to delete category"),
      ),
    onSuccess: invalidate,
  });
  return { create, update, remove };
}
