import { useContext, useState } from "react";

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Search, Sparkles, X } from "lucide-react";

import { MediaContext } from "@/components/partner-context";
import { Button } from "@/components/ui/button";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { Counts, UsageEntry } from "@/lib/media-library/usage";

import { useMediaRequest, type Shelf, type Item } from "./client";

type Match = { mode: "text" | "semantic" | "inventory"; ids: string[] } | { mode: "duplicates"; groups: string[][] };
type Filter = "all" | "published" | "scheduled" | "unused" | "duplicates";
export type AssistantFilter = { albumId: string; messageId: string };
export type View = { filter: Filter; query?: string; suggest?: boolean; assistant?: AssistantFilter };
export const initial: View = { filter: "all" };

export function useDiscovery(
  userId: string | undefined,
  view: View,
  consent: boolean | null | undefined,
  albumId?: string,
) {
  const mediaRequest = useMediaRequest();
  const { filter, query, suggest, assistant } = view;
  const active = filter !== "all" || !!query || !!assistant;
  const mode = filter === "duplicates" ? "duplicates" : suggest ? "suggest" : query ? "search" : "inventory";
  const key = ["media-library", userId, useContext(MediaContext)?.workspaceId, albumId];
  const usage = useQuery({
    queryKey: [...key, "usage"],
    queryFn: () =>
      mediaRequest<{ counts: Record<string, Counts>; drafts?: Record<string, number> }>({ action: "usage" }),
    retry: false,
  });
  const selection = useQuery({
    queryKey: [...key, "assistant-results", assistant, consent],
    queryFn: () => mediaRequest<{ ids: string[] }>({ action: "discover", mode: "assistant", ...assistant }),
    enabled: !!assistant && !!consent,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const needsMatches = active && (!assistant || mode !== "inventory");
  const matches = useQuery({
    queryKey: [...key, "discover", mode, query, consent],
    queryFn: () => mediaRequest<Match>({ action: "discover", query, mode, albumId }),
    enabled: needsMatches && consent !== undefined && (!suggest || !!consent),
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
  });
  const groups = matches.data?.mode === "duplicates" ? matches.data.groups : undefined;
  const baseIds = matches.data?.mode === "duplicates" ? matches.data.groups.flat() : matches.data?.ids;
  // Intersect with the full search, including pages that have not been opened yet.
  const allowed = assistant && needsMatches ? new Set(baseIds) : null;
  const ids = assistant ? selection.data?.ids.filter((id) => !allowed || allowed.has(id)) : baseIds;
  const requiresUsage = filter === "published" || filter === "scheduled" || filter === "unused";
  const counts = usage.data?.counts;
  const drafts = usage.data?.drafts;
  const ranked = requiresUsage
    ? ids?.filter((id) => (filter === "unused" ? !counts?.[id] && !drafts?.[id] : !!counts?.[id]?.[filter]))
    : ids;
  // Page the ranked selection, not the gallery. Never send a draft or make a
  // new embedding request for each thumbnail page or processing poll.
  const pages = useInfiniteQuery({
    queryKey: [...key, "matches", ranked],
    enabled: active && !!ranked?.length && (!requiresUsage || !!counts),
    initialPageParam: 0,
    queryFn: async ({ pageParam }) => {
      const assetIds = ranked!.slice(pageParam, pageParam + 100);
      const { items } = await mediaRequest<Shelf>({ action: "list", assetIds });
      const byId = new Map(items.map((item) => [item.id, item]));
      return assetIds.flatMap((id) => byId.get(id) ?? []);
    },
    getNextPageParam: (_last, _all, offset) => (offset + 100 < (ranked?.length ?? 0) ? offset + 100 : undefined),
    retry: false,
  });
  const error = usage.error ?? (active ? (selection.error ?? matches.error ?? pages.error) : null);
  const loading =
    active &&
    ((!!assistant && !!consent && selection.isPending) ||
      (needsMatches && matches.isPending) ||
      (requiresUsage && usage.isPending) ||
      (!!ranked?.length && pages.isPending));
  return {
    active,
    counts,
    drafts,
    pages,
    groups,
    items: pages.data?.pages.flat() ?? [],
    total: ranked?.length ?? 0,
    loading,
    error,
    textOnly: matches.data?.mode === "text",
  };
}

export function DiscoverBar({
  view,
  change,
  postText,
  consent,
}: {
  view: View;
  change: (view: View) => void;
  postText?: string;
  consent: boolean | null;
}) {
  const { copy } = useUiCopy();
  const [text, setText] = useState(view.suggest ? "" : (view.query ?? ""));
  const draft = postText?.trim().slice(0, 1000);
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <form
        className="flex min-w-0 flex-[1_1_10rem] items-center rounded-lg border bg-background focus-within:ring-1 focus-within:ring-ring"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          change({ query: text.trim() || undefined, filter: view.filter === "duplicates" ? "all" : view.filter });
        }}>
        <input
          aria-label={copy("Search all media")}
          placeholder={consent ? copy("Search all media…") : copy("Search filenames…")}
          maxLength={1000}
          value={text}
          onChange={(event) => setText(event.target.value)}
          className="h-9 min-w-0 flex-1 pl-3 text-sm outline-none placeholder:text-muted-foreground"
        />
        {(text || (view.query && !view.suggest)) && (
          <button
            type="button"
            className="p-2 text-muted-foreground"
            aria-label={copy("Clear search")}
            onClick={() => {
              setText("");
              change({ filter: view.filter, assistant: view.assistant });
            }}>
            <X className="size-4" />
          </button>
        )}
        <button type="submit" className="p-2" aria-label={copy("Search")}>
          <Search className="size-4" />
        </button>
      </form>
      <select
        aria-label={copy("Filter all media")}
        value={view.filter}
        className="h-9 max-w-full rounded-lg border bg-card px-2 text-sm"
        onChange={(e) => {
          const filter = e.target.value as Filter;
          if (filter === "duplicates") {
            setText("");
            change({ filter });
          } else change({ ...view, filter });
        }}>
        <option value="all">{copy("All files")}</option>
        <option value="published">{copy("Published")}</option>
        <option value="scheduled">{copy("Scheduled")}</option>
        <option value="unused">{copy("Unused")}</option>
        <option value="duplicates">{copy("Duplicates")}</option>
      </select>
      {draft && consent && !view.suggest && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          title={copy("Use up to 1,000 characters of this post for AI search")}
          onClick={() => {
            setText("");
            change({ filter: "all", query: draft, suggest: true });
          }}>
          <Sparkles />
          {copy("Suggest for this post")}
        </Button>
      )}
    </div>
  );
}

export function UsageBadge({ usage }: { usage: Counts & { drafts?: number } }) {
  const { copy, locale } = useUiCopy();
  const times = (count: number) => (count > 1 ? " ×" + new Intl.NumberFormat(locale).format(count) : "");
  const pill =
    "flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold leading-4 shadow-sm ring-1 ring-black/15 sm:text-[11px]";
  return (
    <span className="pointer-events-none absolute right-1.5 bottom-1.5 flex flex-col items-end gap-1">
      {!!usage.published && (
        <span className={pill + " bg-emerald-200 text-emerald-950"}>
          {copy("Published")}
          {times(usage.published)}
        </span>
      )}
      {!!usage.scheduled && (
        <span className={pill + " bg-sky-200 text-sky-950"}>
          {copy("Scheduled")}
          {times(usage.scheduled)}
        </span>
      )}
      {!!usage.drafts && (
        <span className={pill + " bg-amber-200 text-amber-950"}>
          {copy("In drafts")}
          {times(usage.drafts)}
        </span>
      )}
      {!usage.published && !usage.scheduled && !usage.drafts && (
        <span className="rounded-full bg-black/45 px-1.5 py-px text-[10px] font-medium leading-[14px] text-white/90">
          {copy("Unused")}
        </span>
      )}
    </span>
  );
}

export function History({ item }: { item: Item }) {
  const { copy, locale } = useUiCopy();
  const mediaRequest = useMediaRequest();
  const context = useContext(MediaContext);
  const userId = context?.userId;
  const [open, setOpen] = useState(false);
  const result = useQuery({
    queryKey: ["media-library", userId, context?.workspaceId, "history", item.id],
    queryFn: () => mediaRequest<{ history: UsageEntry[] }>({ action: "usage", assetId: item.id }),
    enabled: open,
    retry: false,
  });
  const count = item.usage ? item.usage.published + item.usage.scheduled : 0;
  return (
    <div className="relative">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="rounded-full bg-white/10 px-3 py-1.5 text-xs hover:bg-white/20">
        {copy("Post history")}
        {item.usage && " · " + (count || (item.usage.drafts ? copy("In drafts") : copy("Unused")))}
      </button>
      {open && (
        <div className="absolute top-full -right-10 z-10 mt-2 max-h-[60dvh] w-[min(22rem,90vw)] overflow-auto rounded-xl border border-white/20 bg-zinc-950 p-3 text-sm shadow-xl">
          {result.isPending
            ? copy("Loading history…")
            : (result.error?.message ??
              (result.data?.history.length
                ? result.data.history.map((post) => (
                    <a
                      key={[post.id, post.status, post.date].join(":")}
                      href={
                        "/posts/" +
                        encodeURIComponent(post.id) +
                        (post.workspaceId ? "?workspace=" + encodeURIComponent(post.workspaceId) : "")
                      }
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block rounded-lg px-2 py-3 hover:bg-white/10">
                      <div className="text-xs text-white/70">
                        {post.status === "published" ? copy("Published") : copy("Scheduled")} ·{" "}
                        {new Date(post.date).toLocaleString(locale)}
                      </div>
                      <div className="my-1 line-clamp-2 break-words">{post.message || copy("View post")}</div>
                      <div className="text-xs capitalize text-white/70">{post.platforms.join(" · ")}</div>
                    </a>
                  ))
                : copy("No published or scheduled posts.")))}
        </div>
      )}
    </div>
  );
}
