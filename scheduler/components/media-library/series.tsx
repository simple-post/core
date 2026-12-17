import { useContext, useState } from "react";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ArrowRight, Images, Layers3, Sparkles } from "lucide-react";

import { MediaContext } from "@/components/partner-context";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { batchPhotos, type Settings, type Source, type PlanSummary } from "@/lib/media-series/plan";
import { cn } from "@/lib/utils";

import { PhotoPicker, sameLibrary } from "./photo-picker";
import { Activity, api, field, Field, Photo, soft, Time } from "./series-parts";

import type { Album, Item } from "./client";

type Suggestion = { groups: string[][]; items: Item[] };
type Lineup = { posts: { ids: string[]; kept?: boolean }[]; items: Item[] };
const same = (a?: string[], b?: string[]) => JSON.stringify(a) === JSON.stringify(b);
const unique = (items: Item[]) => [...new Map(items.map((item) => [item.id, item] as const)).values()];
// Posts the user picked by hand keep their photos and position. Only the
// remaining posts follow a new suggestion.
function merge(lineup: Lineup, next: Suggestion): Lineup {
  const kept = lineup.posts.filter((p) => p.kept);
  const taken = new Set(kept.flatMap((p) => p.ids));
  const open = next.groups
    .map((group) => group.filter((id) => !taken.has(id)))
    .filter((group) => group.length > 0)
    .slice(0, Math.max(next.groups.length - kept.length, 0))
    .map((ids) => ({ ids }));
  return {
    posts: [...lineup.posts.flatMap((p) => (p.kept ? [p] : open.splice(0, 1))), ...open],
    items: unique([...lineup.items, ...next.items]),
  };
}

export function defaults(): Settings {
  const first = new Date();
  first.setDate(first.getDate() + 1);
  first.setHours(10, 0, 0, 0);
  return {
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    first: first.toISOString(),
    days: 1,
    brief: "",
    accountIds: [],
    action: "draft",
    repeat: false,
    generate: false,
    source: null,
    posts: [],
  };
}
export function Amount({
  label,
  max,
  value,
  change,
}: {
  label: string;
  max: number;
  value: number;
  change: (n: number) => void;
}) {
  return (
    <Field label={label}>
      <select className={field} value={value} onChange={(e) => change(Number(e.target.value))}>
        {Array.from({ length: max }, (_, i) => (
          <option key={i}>{i + 1}</option>
        ))}
      </select>
    </Field>
  );
}
export function Cadence({ settings, change }: { settings: Settings; change: (value: Partial<Settings>) => void }) {
  return (
    <div className="flex flex-wrap gap-3">
      <Field label="First post">
        <Time at={settings.first} zone={settings.zone} change={(first) => change({ first })} />
      </Field>
      <Field label="Frequency">
        <select className={field} value={settings.days} onChange={(e) => change({ days: Number(e.target.value) })}>
          {Array.from({ length: 90 }, (_, i) => (
            <option key={i} value={i + 1}>
              {i === 0 ? "Daily" : i === 6 ? "Weekly" : "Every " + (i + 1) + " days"}
            </option>
          ))}
        </select>
      </Field>
    </div>
  );
}
type Props = {
  activity?: string;
  albums: Album[];
  albumId: string;
  selected: Item[];
  close: () => void;
  open: (id: string) => void;
};
export function Series({ activity, albums, albumId, selected, close, open }: Props) {
  const ctx = useContext(MediaContext);
  const workspaceId = ctx?.workspaceId ?? null;
  const history = activity !== undefined;
  const status = useQuery({
    queryKey: ["media-library", ctx?.userId, ctx?.workspaceId, "series-notice"],
    queryFn: () => api<PlanSummary[]>("status", { workspaceId }),
    enabled: history,
    refetchInterval: history ? 8000 : false,
  });
  const [busy, work] = useState(false),
    [error, fail] = useState("");
  const [settings, set] = useState(defaults);
  const [sourceId, choose] = useState(
    albumId || albums.find((a) => !a.series && a.sections.some((s) => s._count.sectionAssets))?.id || "",
  );
  const source = albums.find((a) => a.id === sourceId);
  const [size, resize] = useState(3),
    [limit, prepare] = useState(3);
  const [order, arrange] = useState<Source["order"]>("ordered");
  const [title, name] = useState("");
  const [key] = useState(() => crypto.randomUUID());
  const manual = selected.length > 0;
  // A hand-edited lineup is never replaced without the user accepting it.
  const [custom, customize] = useState<Lineup | undefined>(() =>
    manual
      ? {
          items: selected,
          posts: batchPhotos(
            selected.map((item) => item.id),
            3,
          ).map((ids) => ({ ids, kept: true })),
        }
      : undefined,
  );
  const [basis, rebase] = useState<Suggestion>();
  const [query, search] = useState("");
  const [editing, edit] = useState<number>();
  const label = ((!manual && source?.name) || "Selected photos").slice(0, 66) + " series";
  const plans = status.data ?? [];
  const seriesAlbums = albums.filter((a) => a.series).reverse();
  async function run(fn: () => Promise<void>) {
    work(true);
    fail("");
    try {
      await fn();
    } catch (error_) {
      fail((error_ as Error).message);
    } finally {
      work(false);
    }
  }
  const selection: Source | null = manual ? null : { albumId: sourceId, size, order, query: query || undefined };
  const preview = useQuery({
    queryKey: ["media-library", ctx?.userId, workspaceId, "series-preview", selection, limit, source?.version],
    enabled: !manual && !history && !!source,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    placeholderData: keepPreviousData,
    queryFn: () => api<Suggestion>("preview", { source: selection, limit, workspaceId }),
  });
  const finding = !manual && !!source && preview.isFetching;
  const suggestion = source ? preview.data : undefined;
  const lineup: Lineup = custom ?? {
    posts: (suggestion?.groups ?? []).map((ids) => ({ ids })),
    items: suggestion?.items ?? [],
  };
  let pending: Lineup | undefined;
  if (custom && !manual && suggestion && !preview.isPlaceholderData && suggestion !== basis) {
    const next = merge(custom, suggestion);
    if (JSON.stringify(next.posts) !== JSON.stringify(custom.posts)) pending = next;
  }
  const groups = lineup.posts.map((p) => p.ids);
  const total = groups.flat().length;
  const library = selected[0]?.id ?? sourceId;
  const choices = albums
    .filter((a) => !a.series && sameLibrary(a.id, library) && a.sections.some((s) => s._count.sectionAssets))
    .sort((a, b) => Number(b.id === albumId) - Number(a.id === albumId));
  function pick(index: number, picked: Item[]) {
    if (!custom) rebase(suggestion);
    customize({
      posts: lineup.posts.map((p, i) => (i === index ? { ids: picked.map((item) => item.id), kept: true } : p)),
      items: unique([...lineup.items, ...picked]),
    });
    edit(undefined);
  }
  function regroup(count: number) {
    resize(count);
    if (manual && custom)
      customize({
        ...custom,
        posts: batchPhotos(
          custom.posts.flatMap((p) => p.ids),
          count,
        ).map((ids) => ({ ids, kept: true })),
      });
  }
  async function create() {
    if (groups.length === 0)
      throw new Error("No unused photos matched. Select photos directly to reuse them or try another album.");
    if (groups.length > 12)
      throw new Error("Choose fewer photos or increase photos per post. You can prepare up to 12 posts at once.");
    const { galleryId } = await api<{ galleryId: string }>("create", {
      name: title.trim() || label,
      requestKey: key,
      groups,
      settings: { ...settings, source: selection, repeat: false },
      workspaceId,
    });
    open(galleryId);
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !busy) close();
      }}>
      <DialogContent className={"max-h-[92dvh] overflow-y-auto " + (history ? "sm:max-w-3xl" : "sm:max-w-2xl")}>
        <DialogTitle className="flex items-center gap-2">
          <Layers3 className="size-5 text-primary" />
          {history ? "Series" : "Create Post Series"}
        </DialogTitle>
        <DialogDescription>
          {history
            ? "Open a series album or check what happened to each post."
            : "Describe the series and check the photos in each post. Nothing is scheduled until you review the drafts."}
        </DialogDescription>
        {history ? (
          <>
            {seriesAlbums.length > 0 && (
              <div className="max-h-44 overflow-y-auto rounded-xl border p-1">
                {seriesAlbums.map((a) => (
                  <button
                    key={a.id}
                    onClick={() => open(a.id)}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-muted">
                    <span className="truncate">{a.name}</span>
                    <span className="ml-auto shrink-0 text-xs text-muted-foreground">{a.sections.length} sections</span>
                    <ArrowRight className="size-4" />
                  </button>
                ))}
              </div>
            )}
            <h3 className="mt-2 text-sm font-medium">History</h3>
            {status.isLoading ? (
              "Loading…"
            ) : status.error ? (
              status.error.message
            ) : (
              <Activity
                series={[...plans].sort((a, b) => Number(b.id === activity) - Number(a.id === activity))}
                busy={busy}
                update={(action, id) =>
                  run(async () => {
                    await api(action, { id, workspaceId });
                    await status.refetch();
                  })
                }
              />
            )}
          </>
        ) : (
          <fieldset disabled={busy} className="grid min-w-0 gap-4">
            <div className="grid gap-2">
              <Field label={manual ? "Brief (optional)" : "What should this series show?"}>
                <textarea
                  className={field + " h-auto py-2"}
                  rows={2}
                  placeholder="A road trip along the coast, ending with sunset in the outback"
                  value={settings.brief}
                  maxLength={400}
                  onChange={(e) => set({ ...settings, brief: e.target.value })}
                  onKeyDown={(e) => {
                    if (manual || e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
                    e.preventDefault();
                    search(settings.brief.trim());
                  }}
                />
              </Field>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                {!manual && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={!source || settings.brief.trim() === query}
                    onClick={() => search(settings.brief.trim())}>
                    <Sparkles />
                    Find photos
                  </Button>
                )}
                <span className={soft}>
                  {manual
                    ? "Guides captions and the suggestions when you change photos."
                    : query
                      ? "The brief also guides caption suggestions."
                      : "Finds matching unused photos and guides captions."}
                </span>
                {query && (
                  <button
                    type="button"
                    className="cursor-pointer text-xs underline underline-offset-2"
                    onClick={() => search("")}>
                    Show all unused photos
                  </button>
                )}
              </div>
            </div>
            <div className="flex flex-wrap gap-3 [&>label]:grow">
              {!manual && (
                <div className="min-w-48 flex-[2]">
                  <Field label="Album">
                    <select className={field} value={sourceId} onChange={(e) => choose(e.target.value)}>
                      <option value="" disabled>
                        Choose album
                      </option>
                      {albums
                        .filter((a) => !a.series)
                        .map((a) => (
                          // Photos picked by hand stay in the series, so the album cannot switch library under them.
                          <option key={a.id} value={a.id} disabled={!!custom && !sameLibrary(a.id, sourceId)}>
                            {a.name}
                            {a.connected ? " · Simple Photo" : ""}
                          </option>
                        ))}
                    </select>
                  </Field>
                </div>
              )}
              {!manual && (
                <Field label="Unused photos">
                  <select className={field} value={order} onChange={(e) => arrange(e.target.value as Source["order"])}>
                    <option value="ordered">Album order</option>
                    <option value="shuffle">Shuffle</option>
                    <option value="section">Keep sections</option>
                  </select>
                </Field>
              )}
              {order !== "section" && <Amount label="Photos per post" max={10} value={size} change={regroup} />}
              {!manual && <Amount label="Posts" max={12} value={limit} change={prepare} />}
            </div>
            <section aria-label="Photos in each post" className="grid min-w-0 gap-2">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <h3 className="text-xs font-medium">Photos</h3>
                <span role="status" className={soft}>
                  {finding
                    ? "Finding photos…"
                    : groups.length > 0
                      ? "Open a post to swap, reorder or remove photos."
                      : ""}
                </span>
                {custom && !manual && (
                  <button
                    type="button"
                    className="ml-auto cursor-pointer text-xs underline underline-offset-2"
                    onClick={() => {
                      customize(undefined);
                      rebase(undefined);
                    }}>
                    Reset my picks
                  </button>
                )}
              </div>
              {!manual && source && preview.error && (
                <p role="alert" className="text-sm text-destructive">
                  {preview.error.message}
                </p>
              )}
              {pending && (
                <div
                  role="status"
                  className="flex flex-wrap items-center gap-2 rounded-xl border border-primary/40 bg-primary/5 p-2.5 text-xs">
                  <Sparkles className="size-4 shrink-0 text-primary" />
                  <span className="mr-auto">New suggestions are ready. Posts you picked stay as they are.</span>
                  <Button type="button" size="sm" variant="ghost" onClick={() => rebase(suggestion)}>
                    Keep current
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => {
                      customize(pending);
                      rebase(suggestion);
                    }}>
                    Use suggestions
                  </Button>
                </div>
              )}
              {groups.length > 0 || pending ? (
                <ol aria-busy={finding} className={cn("grid min-w-0 gap-2", finding && "opacity-60")}>
                  {Array.from({ length: Math.max(groups.length, pending?.posts.length ?? 0) }, (_, i) => {
                    const post = lineup.posts[i];
                    const next = pending?.posts[i];
                    const differs = !!pending && !same(post?.ids, next?.ids);
                    return (
                      <li key={i} className="min-w-0 rounded-xl border bg-background p-2.5">
                        {post && (
                          <button
                            type="button"
                            disabled={finding}
                            aria-label={
                              "Post " +
                              (i + 1) +
                              ", " +
                              post.ids.length +
                              " photos" +
                              (post.kept && !manual ? ", your pick" : "") +
                              ". Change photos"
                            }
                            onClick={() => edit(i)}
                            className="group grid w-full cursor-pointer gap-2 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-4 focus-visible:ring-offset-background disabled:cursor-default">
                            <span className="flex items-center gap-2 text-xs font-medium">
                              Post {i + 1}
                              <span className="font-normal text-muted-foreground">
                                {post.ids.length} {post.ids.length === 1 ? "photo" : "photos"}
                              </span>
                              {post.kept && !manual && (
                                <span className="rounded-full bg-secondary px-2 py-0.5 text-[10px]">Your pick</span>
                              )}
                              <span className="ml-auto flex items-center gap-1 font-normal text-muted-foreground group-hover:text-foreground">
                                <Images className="size-3.5" />
                                Change photos
                              </span>
                            </span>
                            <span className="flex flex-wrap gap-1.5">
                              {post.ids.map((id) => (
                                <Photo
                                  key={id}
                                  item={lineup.items.find((a) => a.id === id)}
                                  className="size-14 rounded-lg sm:size-16"
                                />
                              ))}
                            </span>
                          </button>
                        )}
                        {differs && (
                          <div className={cn("grid gap-1.5", post && "mt-2 border-t pt-2")}>
                            <span className="text-xs text-primary">
                              {next ? (post ? "Suggested instead" : "New post " + (i + 1)) : "Would be removed"}
                            </span>
                            {next && (
                              <span className="flex flex-wrap gap-1.5">
                                {next.ids.map((id) => (
                                  <Photo
                                    key={id}
                                    item={pending?.items.find((a) => a.id === id)}
                                    className="size-12 rounded-md"
                                  />
                                ))}
                              </span>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ol>
              ) : (
                !manual &&
                !finding &&
                source &&
                !preview.error && (
                  <p className={soft}>
                    {query
                      ? "No unused photos match this brief. Try other words or show all unused photos."
                      : "No unused photos here. Select photos in the album to reuse them."}
                  </p>
                )
              )}
            </section>
            <div className="flex flex-wrap gap-3 border-t pt-4">
              <div className="min-w-48 flex-1">
                <Field label="Series name">
                  <input
                    className={field}
                    maxLength={80}
                    placeholder={label}
                    value={title}
                    onChange={(e) => name(e.target.value)}
                  />
                </Field>
              </div>
              <Cadence settings={settings} change={(v) => set({ ...settings, ...v })} />
            </div>
            <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-3 border-t bg-card py-3">
              <span className={soft}>
                {total} {total === 1 ? "photo" : "photos"} · {groups.length} {groups.length === 1 ? "post" : "posts"}
              </span>
              {groups.length > 12 && (
                <p role="alert" className="text-xs text-destructive">
                  Choose fewer photos or increase photos per post to fit 12 posts.
                </p>
              )}
              <Button
                disabled={groups.length === 0 || finding || groups.length > 12 || (!manual && !source)}
                onClick={() => run(create)}>
                {busy ? "Preparing…" : "Create Post Series"}
                <ArrowRight />
              </Button>
              {error && (
                <p role="alert" className="w-full text-sm text-destructive">
                  {error}
                </p>
              )}
            </div>
          </fieldset>
        )}
        {history && error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {!history && editing !== undefined && lineup.posts[editing] && (
          <PhotoPicker
            title={"Photos for post " + (editing + 1)}
            current={lineup.posts[editing].ids.flatMap((id) => lineup.items.find((a) => a.id === id) ?? [])}
            taken={
              new Map(
                lineup.posts.flatMap((p, i) =>
                  i === editing ? [] : p.ids.map((id) => [id, "post " + (i + 1)] as const),
                ),
              )
            }
            albumId={manual ? undefined : sourceId}
            albums={choices}
            brief={settings.brief}
            confirm="Use these photos"
            close={() => edit(undefined)}
            save={(picked) => pick(editing, picked)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
