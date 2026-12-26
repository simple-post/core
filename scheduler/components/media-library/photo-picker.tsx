import { useContext, useState } from "react";

import { useInfiniteQuery } from "@tanstack/react-query";
import { ArrowLeftRight, ChevronLeft, ChevronRight, Sparkles, X } from "lucide-react";

import { MediaContext } from "@/components/partner-context";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { cn } from "@/lib/utils";

import { api, field, Photo, soft } from "./series-parts";

import type { Album, Item } from "./client";

// Linked Simple Photo ids carry a prefix. A post never mixes the two libraries.
export const sameLibrary = (a: string, b: string) => a.startsWith("photo:") === b.startsWith("photo:");

const page = 40;
const limit = 10;
const mini =
  "grid size-6 cursor-pointer place-items-center rounded-md text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-30 [&_svg]:size-3.5";
const badge =
  "absolute top-1 left-1 flex size-5 items-center justify-center rounded-full bg-primary font-mono text-[11px] font-semibold text-primary-foreground";

type Props = {
  title: string;
  note?: string;
  /** Photos in this post now, in posting order. */
  current: Item[];
  /** Photos that belong to other posts, with the label of their post. */
  taken?: Map<string, string>;
  /** The series source album. The picker can also browse albums within this library. */
  albumId?: string;
  albums?: Album[];
  /** The series brief. It seeds the first suggestions. */
  brief?: string;
  min?: number;
  confirm: string;
  save: (items: Item[]) => void | Promise<void>;
  close: () => void;
};

/**
 * Choose the photos of one post. The top row is the post as it will be saved,
 * so every addition, removal and reorder is visible before anything changes.
 */
export function PhotoPicker({
  title,
  note,
  current,
  taken,
  albumId,
  albums = [],
  brief = "",
  min = 1,
  confirm,
  save,
  close,
}: Props) {
  const { copy } = useUiCopy();
  const context = useContext(MediaContext);
  const workspaceId = context?.workspaceId ?? null;
  const [chosen, choose] = useState(current);
  const [target, replace] = useState<number>();
  const [text, type] = useState(brief);
  const [query, search] = useState(brief.trim());
  const [sourceId, browse] = useState(albumId ?? albums[0]?.id ?? "");
  const [busy, work] = useState(false);
  const [error, fail] = useState("");
  const pages = useInfiniteQuery({
    queryKey: ["media-library", context?.userId, workspaceId, "series-browse", sourceId, query],
    enabled: !!sourceId,
    initialPageParam: 0,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    queryFn: ({ pageParam }) =>
      api<{ items: Item[]; total: number }>("preview", {
        workspaceId,
        limit: 1,
        browse: pageParam,
        source: { albumId: sourceId, order: "ordered", size: 1, query: query || undefined },
      }),
    getNextPageParam: (last, all) => (all.length * page < last.total ? all.length * page : undefined),
  });
  const found = [...new Map(pages.data?.pages.flatMap((p) => p.items.map((i) => [i.id, i] as const))).values()];
  const total = pages.data?.pages[0]?.total ?? 0;
  const picked = new Map(chosen.map((item, i) => [item.id, i + 1] as const));
  const before = new Set(current.map((item) => item.id));
  const added = chosen.filter((item) => !before.has(item.id)).length;
  const removed = current.filter((item) => !picked.has(item.id));
  const changed = added > 0 || removed.length > 0 || chosen.some((item, i) => item.id !== current[i]?.id);
  const full = chosen.length >= limit;
  const summary = [
    added && copy("{{count, number}} new", { count: added }),
    removed.length > 0 && copy("{{count, number}} removed", { count: removed.length }),
    changed && !added && removed.length === 0 && copy("new order"),
  ].filter(Boolean);
  function toggle(item: Item) {
    fail("");
    if (target !== undefined) {
      // Preserve the slot, even in a full ten-photo carousel.
      const next = [...chosen];
      const other = chosen.findIndex((i) => i.id === item.id);
      if (other !== -1) next[other] = chosen[target];
      next[target] = item;
      replace(undefined);
      choose(next);
      return;
    }
    choose(picked.has(item.id) ? chosen.filter((i) => i.id !== item.id) : [...chosen, item]);
  }
  function move(index: number, by: number) {
    replace(undefined);
    const next = [...chosen];
    next.splice(index + by, 0, ...next.splice(index, 1));
    choose(next);
  }
  async function submit() {
    work(true);
    fail("");
    try {
      await save(chosen);
    } catch (error_) {
      fail(copy((error_ as Error).message));
    } finally {
      work(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}>
      <DialogContent className="flex max-h-[94dvh] flex-col gap-3 overflow-y-auto p-4 sm:max-w-3xl sm:p-6">
        <DialogTitle className="pr-8">{title}</DialogTitle>
        <DialogDescription>
          {note ??
            copy("Tap a selected photo to swap it or choose up to {{count, number}} photos below.", { count: limit })}
        </DialogDescription>
        <ol
          aria-label={copy("Photos in this post")}
          className="flex min-h-[6.75rem] shrink-0 gap-2 overflow-x-auto rounded-xl border bg-background p-2">
          {chosen.map((item, i) => (
            <li key={item.id} className="w-[4.5rem] shrink-0">
              <button
                type="button"
                disabled={busy}
                aria-pressed={target === i}
                aria-label={copy("Swap {{name}}", { name: item.name })}
                title={copy("Swap this photo")}
                className={cn(
                  "relative block cursor-pointer rounded-lg focus-visible:ring-2",
                  target === i && "ring-2 ring-primary",
                )}
                onClick={() => replace(target === i ? undefined : i)}>
                <Photo
                  item={item}
                  className={cn("size-[4.5rem] rounded-lg", !before.has(item.id) && "ring-2 ring-primary ring-inset")}
                />
                <span className={badge}>{i + 1}</span>
                {!before.has(item.id) && (
                  <span className="absolute right-1 bottom-1 rounded bg-primary px-1 text-[10px] font-semibold text-primary-foreground">
                    {copy("New")}
                  </span>
                )}
                <span className="absolute top-1 right-1 rounded bg-black/60 p-1 text-white">
                  <ArrowLeftRight className="size-3" />
                </span>
              </button>
              <div className="mt-1 flex justify-between">
                <button
                  type="button"
                  className={mini}
                  disabled={busy || i === 0}
                  aria-label={copy("Move {{name}} earlier", { name: item.name })}
                  onClick={() => move(i, -1)}>
                  <ChevronLeft />
                </button>
                <button
                  type="button"
                  className={mini}
                  disabled={busy}
                  aria-label={copy("Remove {{name}} from this post", { name: item.name })}
                  onClick={() => {
                    replace(undefined);
                    choose(chosen.filter((i) => i.id !== item.id));
                  }}>
                  <X />
                </button>
                <button
                  type="button"
                  className={mini}
                  disabled={busy || i === chosen.length - 1}
                  aria-label={copy("Move {{name}} later", { name: item.name })}
                  onClick={() => move(i, 1)}>
                  <ChevronRight />
                </button>
              </div>
            </li>
          ))}
          {removed.map((item) => (
            <li key={item.id} className="w-[4.5rem] shrink-0">
              <button
                type="button"
                disabled={busy || (full && target === undefined)}
                aria-label={copy("Restore {{name}}", { name: item.name })}
                onClick={() => toggle(item)}
                className="relative block cursor-pointer rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default">
                <Photo item={item} className="size-[4.5rem] rounded-lg opacity-35 grayscale" />
                <span className="absolute inset-x-1 bottom-1 rounded bg-black/70 text-center text-[10px] text-white">
                  {copy("Removed")}
                </span>
              </button>
              <span className="block h-7 text-center text-[10px] leading-7 text-muted-foreground">
                {copy("Tap to restore")}
              </span>
            </li>
          ))}
          {chosen.length + removed.length === 0 && <li className={soft + " m-auto"}>{copy("Choose photos below.")}</li>}
        </ol>
        <form
          role="search"
          className="flex shrink-0 flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            e.stopPropagation();
            search(text.trim());
          }}>
          {albums.length > 1 && (
            <select
              aria-label={copy("Album to choose from")}
              className={cn(field, "w-auto max-w-44")}
              value={sourceId}
              onChange={(e) => browse(e.target.value)}>
              {albums.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          )}
          <div className="relative min-w-44 flex-1">
            <Sparkles className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-primary" />
            <input
              className={cn(field, "pl-8")}
              aria-label={copy("Describe the photos you want")}
              placeholder={copy("Describe the photos you want, e.g. sunset over the water")}
              maxLength={400}
              value={text}
              onChange={(e) => type(e.target.value)}
            />
          </div>
          <Button type="submit" size="sm" variant="secondary" disabled={!sourceId || text.trim() === query}>
            {copy("Suggest photos")}
          </Button>
        </form>
        <p role="status" className={soft + " shrink-0"}>
          {target !== undefined && (
            <span className="mb-1 flex items-center justify-between gap-2 font-medium text-foreground">
              {copy("Choose a replacement for photo {{number, number}}", { number: target + 1 })}
              <button type="button" className="cursor-pointer underline" onClick={() => replace(undefined)}>
                {copy("Cancel swap")}
              </button>
            </span>
          )}
          {sourceId
            ? pages.isPending
              ? query
                ? copy("Finding matching photos…")
                : copy("Loading photos…")
              : pages.isError
                ? ""
                : (query
                    ? copy("{{count, number}} unused photos match your description.", { count: total })
                    : copy("{{count, number}} unused photos in this album.", { count: total })) + " "
            : copy("There is no album to choose from. You can still reorder or remove photos.")}
          {query && !pages.isPending && (
            <button
              type="button"
              className="cursor-pointer underline underline-offset-2"
              onClick={() => {
                type("");
                search("");
              }}>
              {copy("Show all unused photos")}
            </button>
          )}
        </p>
        <div className="-m-1 min-h-28 flex-1 overflow-y-auto overscroll-contain p-1">
          <ul className="grid grid-cols-3 gap-1.5 sm:grid-cols-5 md:grid-cols-6">
            {found.map((item) => {
              const number = picked.get(item.id);
              const owner = taken?.get(item.id);
              const off = !!owner || (!number && full && target === undefined);
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    disabled={busy || off}
                    aria-pressed={!!number}
                    aria-label={
                      (item.description || item.name) + (owner ? " · " + copy("In {{post}}", { post: owner }) : "")
                    }
                    onClick={() => toggle(item)}
                    className="group relative block aspect-square w-full cursor-pointer overflow-hidden rounded-lg bg-muted outline-offset-2 focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-default">
                    <Photo item={item} className={cn("size-full", off && "opacity-35")} />
                    <span
                      className={cn(
                        "absolute inset-0 rounded-lg",
                        number ? "ring-3 ring-primary ring-inset" : "group-enabled:group-hover:bg-black/15",
                      )}
                    />
                    {number && <span className={badge}>{number}</span>}
                    {owner && (
                      <span className="absolute inset-x-1 bottom-1 truncate rounded bg-black/70 px-1 py-0.5 text-center text-[10px] text-white">
                        {copy("In {{post}}", { post: owner })}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
          {pages.hasNextPage && (
            <div className="mt-3 text-center">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={pages.isFetchingNextPage}
                onClick={() => pages.fetchNextPage()}>
                {pages.isFetchingNextPage ? copy("Loading…") : copy("Show more")}
              </Button>
            </div>
          )}
        </div>
        {(error || pages.error) && (
          <p role="alert" className="shrink-0 text-sm text-destructive">
            {error || copy(pages.error?.message ?? "")}
          </p>
        )}
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-t pt-3">
          <p role="status" className={soft + " mr-auto max-sm:w-full"}>
            {copy("{{selected, number}} of {{count, number}} photos", { selected: chosen.length, count: limit })} ·{" "}
            {summary.length > 0 ? summary.join(" · ") : copy("No changes yet")}
            {chosen.length < min && " · " + copy("Needs at least {{minimum, number}}", { minimum: min })}
          </p>
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={close}>
            {copy("Cancel")}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={busy || target !== undefined || !changed || chosen.length < min}
            onClick={submit}>
            {busy ? copy("Saving…") : confirm}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
