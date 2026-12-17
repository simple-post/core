"use client";
import { useContext, useState } from "react";

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ArrowLeft, Check, Images, Loader2, Search, Video } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogHeader } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { MediaFile } from "@/types";

import { PartnerUserContext } from "./partner-context";
import { PartnerSettingsRow } from "./partner-settings-row";

const endpoint = "/api/partner-link/library";
async function json(url: string, options?: RequestInit) {
  const response = await fetch(url, options);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "Library unavailable.");
  return body;
}
export function usePartnerStatus() {
  const userId = useContext(PartnerUserContext);
  const status = useQuery({
    queryKey: ["partner-connection", userId],
    enabled: !!userId,
    retry: false,
    queryFn: async (): Promise<{ connected: boolean; connection?: { id: string } | null; peerEmail?: string }> =>
      json("/api/partner-link/manage"),
  });
  return { userId, status };
}
export function PartnerSettingsLink() {
  const { copy } = useUiCopy();
  const { userId, status } = usePartnerStatus();
  return userId ? (
    <section className="space-y-3 rounded-xl border border-border bg-card p-4">
      <h2 className="text-sm font-semibold">{copy("Connected apps")}</h2>
      <PartnerSettingsRow
        peerEmail={status.data?.connected ? status.data.peerEmail : undefined}
        pending={!!status.data?.peerEmail && !status.data.connected}
      />
    </section>
  ) : null;
}
export function PartnerLibraryButton({
  disabled,
  open,
  showLabel,
}: {
  disabled: boolean;
  open: () => void;
  showLabel?: boolean;
}) {
  const { copy } = useUiCopy();
  const { status } = usePartnerStatus();
  return status.data?.connected ? (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      aria-label={copy("Add from Simple Photo")}
      title={copy("Add from Simple Photo")}
      disabled={disabled}
      onClick={open}
      className="shrink-0 gap-1.5 px-2 font-normal text-muted-foreground">
      <Images className="size-4 shrink-0" />
      <span className={showLabel ? undefined : "hidden sm:inline"}>{copy("Add from Simple Photo")}</span>
    </Button>
  ) : null;
}
type Gallery = { id: string; name: string; thumbnailUrl?: string | null };
type Item = {
  itemId: string;
  assetId: string;
  name: string;
  mediaType: "image" | "video";
  sectionId: string;
  sectionTitle: string | null;
  thumbnailUrl: string | null;
};
type Props = {
  initialGallery?: Gallery;
  imported?: (albumId: string) => void;
  userId: string;
  remaining: number;
  close: () => void;
  add: (files: MediaFile[]) => void;
  setImporting: (busy: boolean) => void;
};
export function PartnerLibrary({ initialGallery, imported, userId, remaining, close, add, setImporting }: Props) {
  const { copy } = useUiCopy();
  const [gallery, setGallery] = useState<Gallery | null>(initialGallery ?? null);
  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const galleries = useInfiniteQuery({
    queryKey: ["partner-galleries", userId],
    enabled: !gallery,
    retry: false,
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }): Promise<{ galleries: Gallery[] }> =>
      json(endpoint + "?kind=galleries&limit=50&offset=" + pageParam, { signal }),
    getNextPageParam: (last, _pages, offset) => (last.galleries.length === 50 ? offset + 50 : undefined),
  });
  const items = useInfiniteQuery({
    queryKey: ["partner-gallery-media", userId, gallery?.id, query],
    enabled: !!gallery,
    retry: false,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }): Promise<{ items: Item[]; nextOffset: number | null }> =>
      json(
        endpoint +
          "?" +
          new URLSearchParams({
            kind: "gallery-media",
            galleryId: gallery!.id,
            limit: "60",
            offset: String(pageParam),
            q: query,
          }),
        { signal },
      ),
    getNextPageParam: (last) => last.nextOffset ?? undefined,
  });
  const sections = new Map<string, { title: string; items: Item[] }>();
  for (const page of items.data?.pages ?? [])
    for (const item of page.items) {
      const section = sections.get(item.sectionId) ?? {
        title: item.sectionTitle || copy("Untitled section"),
        items: [],
      };
      section.items.push(item);
      sections.set(item.sectionId, section);
    }
  async function importSelected() {
    if (busy || selected.length === 0 || selected.length > remaining) return;
    const copied: MediaFile[] = [];
    setBusy(true);
    setImporting(true);
    setError("");
    try {
      for (const id of selected) {
        const file = await json(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id }),
        });
        copied.push({ ...file, id: crypto.randomUUID() });
      }
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : "An import failed. Retry the remaining selection.");
    } finally {
      if (copied.length > 0) add(copied);
      setSelected(selected.slice(copied.length));
      setBusy(false);
      setImporting(false);
      if (copied.length === selected.length) close();
    }
  }
  const [progress, report] = useState("");
  const [key, resetKey] = useState(() => crypto.randomUUID());
  async function importGallery() {
    if (!gallery || !imported || busy) return;
    const request = (data: object) =>
      json("/api/media", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ galleryId: gallery.id, ...data }),
      });
    setBusy(true);
    setError("");
    report("Preparing…");
    try {
      const { files, galleryId }: { files: { itemId: string; sectionId: string }[]; galleryId: string } = await request(
        { action: "beginImport", requestKey: key },
      );
      for (const [i, file] of files.entries()) {
        report("Importing " + (i + 1) + " of " + files.length);
        await request({ action: "importItem", ...file });
      }
      imported(galleryId);
    } catch (error) {
      setError((error as Error).message + " Retry here to resume. Files already imported will stay in Media.");
    } finally {
      report("");
      setBusy(false);
    }
  }
  const active = gallery ? items : galleries;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}>
      <DialogContent showCloseButton={!busy} className="flex max-h-[88dvh] flex-col overflow-hidden p-0 sm:max-w-3xl">
        <DialogHeader className="border-b px-5 pt-5 pb-4 text-start">
          <DialogTitle>{imported ? "Simple Photo" : copy("Add from Simple Photo")}</DialogTitle>
          <DialogDescription>
            {gallery
              ? imported
                ? "Import a private copy of the full album using your SimplePost storage, or select files for a post. The original stays unchanged."
                : copy("Select photos and videos to add to your post.")
              : copy("Choose a gallery from your connected account.")}
          </DialogDescription>
        </DialogHeader>
        {gallery && (
          <div className="space-y-3 px-5">
            <div className="flex items-center gap-2">
              <Button
                type="button"
                disabled={busy}
                size="icon"
                variant="outline"
                aria-label={copy("Choose another gallery")}
                onClick={() => {
                  resetKey(crypto.randomUUID());
                  setGallery(null);
                  setInput("");
                  setQuery("");
                }}>
                <ArrowLeft />
              </Button>
              <h3 className="truncate font-semibold">{gallery.name}</h3>
              {imported && (
                <Button className="ml-auto" size="sm" disabled={busy} onClick={importGallery}>
                  {progress || "Import album"}
                </Button>
              )}
            </div>
            <div role="search" className="flex gap-2">
              <Input
                aria-label={copy("AI photo search")}
                placeholder={copy("Describe a photo, e.g. a hiker at sunset")}
                maxLength={200}
                disabled={busy}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    setQuery(input.trim());
                  }
                }}
              />
              <Button
                type="button"
                disabled={!input.trim() || busy}
                variant="outline"
                onClick={() => setQuery(input.trim())}>
                <Search className="size-4" />
                {copy("AI search")}
              </Button>
            </div>
            {query && (
              <Button
                size="sm"
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setInput("");
                  setQuery("");
                }}>
                {copy("Clear search")}
              </Button>
            )}
          </div>
        )}
        <div className="min-h-24 flex-1 space-y-5 overflow-y-auto px-5 pb-3">
          {active.isPending && (
            <p role="status" className="text-sm text-muted-foreground">
              {query ? copy("Searching photos…") : gallery ? copy("Loading media…") : copy("Loading galleries…")}
            </p>
          )}
          {active.error && (
            <div role="alert" className="text-sm">
              {active.error.message}{" "}
              <Button size="sm" type="button" variant="ghost" onClick={() => void active.refetch()}>
                {copy("Retry")}
              </Button>
            </div>
          )}
          {!gallery && (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {galleries.data?.pages
                .flatMap((page) => page.galleries)
                .map((g) => (
                  <button
                    type="button"
                    key={g.id}
                    onClick={() => setGallery(g)}
                    className="group min-w-0 overflow-hidden rounded-lg border text-start hover:bg-accent focus-visible:outline-ring">
                    <span className="grid aspect-[3/2] place-items-center overflow-hidden bg-muted">
                      {g.thumbnailUrl ? (
                        <img src={g.thumbnailUrl} alt="" loading="lazy" className="size-full object-cover" />
                      ) : (
                        <Images className="size-6 text-muted-foreground" aria-hidden="true" />
                      )}
                    </span>
                    <span className="block truncate px-3 py-2 text-sm font-medium">{g.name}</span>
                  </button>
                ))}
            </div>
          )}
          {!gallery && galleries.isSuccess && galleries.data.pages[0].galleries.length === 0 && (
            <p className="text-sm text-muted-foreground">{copy("No galleries yet.")}</p>
          )}
          {gallery &&
            [...sections].map(([id, section]) => (
              <section key={id}>
                <h4 className="mb-2 text-sm font-semibold">{section.title}</h4>
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
                  {section.items.map((item) => {
                    const chosen = selected.includes(item.assetId);
                    return (
                      <button
                        key={item.itemId}
                        type="button"
                        aria-label={item.name}
                        title={item.name}
                        aria-pressed={chosen}
                        disabled={busy || (!chosen && selected.length >= remaining)}
                        onClick={() =>
                          setSelected((ids) =>
                            ids.includes(item.assetId)
                              ? ids.filter((id) => id !== item.assetId)
                              : [...ids, item.assetId],
                          )
                        }
                        className={
                          "relative aspect-square overflow-hidden rounded-md border-2 bg-muted focus-visible:outline-ring disabled:opacity-60 " +
                          (chosen ? "border-primary" : "border-transparent hover:border-muted-foreground")
                        }>
                        {item.thumbnailUrl ? (
                          <img
                            src={item.thumbnailUrl}
                            alt=""
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            className="size-full object-cover"
                          />
                        ) : (
                          <Images className="m-auto size-6 text-muted-foreground" />
                        )}
                        {item.mediaType === "video" && (
                          <Video className="absolute bottom-1 start-1 size-4 rounded bg-black/70 text-white" />
                        )}
                        {chosen && (
                          <span className="absolute end-1 top-1 rounded-full bg-primary p-1 text-primary-foreground">
                            <Check className="size-3" />
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </section>
            ))}
          {gallery && items.isSuccess && sections.size === 0 && (
            <p className="text-sm text-muted-foreground">
              {query ? copy("No indexed photos matched your search.") : copy("This gallery has no available media.")}
            </p>
          )}
          {active.hasNextPage && (
            <Button
              type="button"
              variant="outline"
              disabled={active.isFetchingNextPage || busy}
              onClick={() => void active.fetchNextPage()}>
              {copy("Load more")}
            </Button>
          )}
        </div>
        <div className="border-t px-5 py-3">
          {error && (
            <p className="mb-2 text-sm text-destructive" role="alert">
              {error}
            </p>
          )}
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm text-muted-foreground" aria-live="polite">
              {copy("{{total}} selected", { total: selected.length })}
            </span>
            <Button
              type="button"
              disabled={busy || selected.length === 0 || selected.length > remaining}
              onClick={() => void importSelected()}>
              {busy ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  {copy("Adding media…")}
                </>
              ) : selected.length > 0 ? (
                copy("Add {{total}} to post", { total: selected.length })
              ) : (
                "Add to post"
              )}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
