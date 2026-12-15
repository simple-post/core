"use client";

import { useContext, useRef, useState, type ComponentProps } from "react";

import { useRouter } from "next/navigation";

import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { FolderPlus, Plus, Sparkles, Upload, X } from "lucide-react";

import { MediaContext } from "@/components/partner-context";
import { PartnerLibrary, usePartnerStatus } from "@/components/partner-library";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import type { MediaFile } from "@/types";

import { Assistant } from "./assistant";
import { attachMedia, mediaRequest, type Shelf } from "./client";
import { Albums, Confirm, Options, Selection, Settings, type Prompt } from "./controls";
import { gallerySections, selectRange } from "./gallery";
import { GalleryView, Lightbox } from "./gallery-view";
import { useUploads } from "./uploads";

type Picker = ComponentProps<typeof PartnerLibrary>;
export function Library({ picker }: { picker?: Picker }) {
  const router = useRouter();
  const client = useQueryClient();
  const userId = useContext(MediaContext)?.userId;
  const [albumId, setAlbumId] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const anchor = useRef("");
  const [connected, setConnected] = useState(false);
  const [assistant, setAssistant] = useState(false);
  const [settings, setSettings] = useState(false);
  const [prompt, setPrompt] = useState<Prompt>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [preview, show] = useState("");
  const upload = useRef<HTMLInputElement>(null);
  const destination = useRef("");
  const connection = usePartnerStatus().status.data;
  const queryKey = ["media-library", userId];
  const query = useInfiniteQuery({
    queryKey: [...queryKey, albumId],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      mediaRequest<Shelf>({ action: "list", albumId: albumId || undefined, offset: pageParam }),
    getNextPageParam: (last, _pages, offset) =>
      last.items.length > 0 && offset + last.items.length < last.total ? offset + last.items.length : undefined,
    retry: false,
    refetchInterval: (q) =>
      q.state.data?.pages.some(
        (data) =>
          data.waiting ||
          data.items.some(
            (i) =>
              i.status === "processing" ||
              (data.ai.configured &&
                data.ai.monthlyRemaining > 0 &&
                (i.pending || ["queued", "processing"].includes(i.analysis?.status ?? ""))),
          ),
      )
        ? 4000
        : false,
  });
  const data = query.data?.pages[0];
  const items = [...new Map(query.data?.pages.flatMap((page) => page.items.map((i) => [i.id, i] as const))).values()];
  const album = data?.albums.find((a) => a.id === albumId);
  const max = picker?.remaining ?? 35;
  const refresh = () => client.invalidateQueries({ queryKey });
  const uploads = useUploads(items);
  const sections = gallerySections(items, album);
  const ordered = sections.flatMap((s) => s.files);
  const selectable = ordered
    .filter((i) => i.status !== "processing" && (!picker || i.status === "ready"))
    .map((i) => i.id);
  const available = new Set(selectable);
  const chosen = selected.filter((id) => available.has(id));
  function clear() {
    setSelected([]);
    anchor.current = "";
  }
  function navigate(id: string) {
    setAlbumId(id);
    clear();
    show("");
    setError("");
    if (!picker) window.scrollTo(0, 0);
  }
  async function mutate(action: string, extra: Record<string, unknown> = {}) {
    setBusy(true);
    setError("");
    try {
      const result = await mediaRequest<{ galleryId?: string }>({ action, albumId, version: album?.version, ...extra });
      if (action === "createAlbum" && result.galleryId) navigate(result.galleryId);
      if (action === "deleteAlbum") navigate("");
      clear();
    } finally {
      await refresh();
      setBusy(false);
    }
  }
  function name(action: string, title: string, value = "", sectionId?: string) {
    const requestKey = crypto.randomUUID();
    setPrompt({
      title,
      value,
      label: value ? "Save" : title,
      save: (next) => mutate(action, { title: next, sectionId, requestKey }),
    });
  }
  function file(sectionId: string, move: boolean, assetIds = chosen, beforeAssetId?: string) {
    const target = data?.albums.find((a) => a.sections.some((s) => s.id === sectionId));
    if (!target) throw new Error("Choose a destination.");
    return mutate("file", {
      sectionId,
      assetIds,
      albumId: target.id,
      version: target.version,
      beforeAssetId,
      ...(move && album ? { from: album.id, fromVersion: album.version } : {}),
    });
  }
  function newAlbumWithSelection() {
    const requestKey = crypto.randomUUID();
    setPrompt({
      title: "New album",
      value: "",
      label: "Create and add",
      save: async (title) => {
        const { galleryId } = await mediaRequest<{ galleryId: string }>({ action: "createAlbum", title, requestKey });
        // Read the new draft's actual version before filing. Replaying a lost
        // response must reuse the album, never create a second one.
        const result = await mediaRequest<Shelf>({ action: "list", albumId: galleryId });
        const target = result.albums.find((a) => a.id === galleryId);
        if (!target) throw new Error("Refresh the library to see the new album.");
        await mutate("file", { albumId: target.id, version: target.version, assetIds: chosen });
        navigate(target.id);
      },
    });
  }
  function attachFiles(media: MediaFile[]) {
    if (picker) {
      picker.add(media);
      picker.close();
      return;
    }
    sessionStorage.setItem("media-handoff-" + userId, JSON.stringify(media));
    router.push("/schedule?fromMedia=1");
  }
  async function submit() {
    setBusy(true);
    setError("");
    picker?.setImporting(true);
    try {
      const imported = await attachMedia(chosen);
      attachFiles(imported.media);
    } catch (error_) {
      setError((error_ as Error).message);
    } finally {
      picker?.setImporting(false);
      setBusy(false);
    }
  }
  function choose(sectionId = "") {
    destination.current = sectionId;
    upload.current?.click();
  }
  function add(files: File[], sectionId?: string) {
    if (data && !picker) uploads.add(files, data.consent, albumId || undefined, sectionId || undefined);
  }
  if (!data)
    return (
      <div className="p-6 text-sm">
        {query.error?.message ?? "Loading media…"}
        {query.isError && <Button onClick={() => query.refetch()}>Retry</Button>}
        {picker && (
          <Button variant="ghost" onClick={() => picker.close()}>
            Cancel
          </Button>
        )}
      </div>
    );
  if (albumId && !album)
    return (
      <Button variant="ghost" onClick={() => navigate("")}>
        Back to All media
      </Button>
    );
  const pending = picker
    ? []
    : uploads.tasks.filter((t) => !album || t.albumId === album.id || (!t.albumId && album.unsorted));
  const create = chosen.length > 0 ? newAlbumWithSelection : () => name("createAlbum", "New album");
  return (
    <div
      className="min-w-0 text-sm"
      role="region"
      aria-label="Media library"
      onKeyDown={(e) => {
        if (
          e.target instanceof HTMLElement &&
          (!e.currentTarget.contains(e.target) || e.target.closest("input,textarea,select,aside,[role=menu]"))
        )
          return;
        if (e.key === "Escape" && !preview && !prompt) clear();
        if ((e.metaKey || e.ctrlKey) && e.key === "a") {
          e.preventDefault();
          setSelected(selectable);
        }
      }}
      onDragOver={(e) => {
        if (!picker && e.dataTransfer.types.includes("Files")) e.preventDefault();
      }}
      onDrop={(e) => {
        e.preventDefault();
        if (!picker) add([...e.dataTransfer.files]);
      }}>
      <div className={cn("mb-3 flex items-center gap-1 sm:mb-4 sm:gap-2", picker && "sticky -top-4 z-20 bg-card py-2")}>
        <h1 className="mr-auto flex min-w-0 items-center gap-3">
          <Albums
            album={album}
            albums={data.albums}
            navigate={navigate}
            connected={!!connection?.connected}
            browse={() => setConnected(true)}
            create={picker ? undefined : create}
          />
          <span className="hidden font-mono text-xs text-muted-foreground sm:inline">{data.total}</span>
        </h1>
        {picker && (
          <Button
            aria-label="Close picker"
            type="button"
            className="size-8"
            variant="ghost"
            size="icon"
            onClick={() => picker.close()}>
            <X />
          </Button>
        )}
        {!picker && (
          <>
            {!album && (
              <Button type="button" className="hidden sm:inline-flex" size="sm" variant="ghost" onClick={create}>
                <FolderPlus />
                New album
              </Button>
            )}
            <Button
              type="button"
              className="px-2 sm:px-3"
              size="sm"
              variant={assistant ? "secondary" : "ghost"}
              aria-label="Assistant"
              aria-expanded={assistant}
              onClick={() => setAssistant(!assistant)}>
              <Sparkles />
              <span className="hidden sm:inline">Assistant</span>
            </Button>
            <input
              hidden
              type="file"
              multiple
              accept="image/*,video/*"
              ref={upload}
              onChange={(e) => {
                add([...(e.target.files ?? [])], destination.current);
                e.target.value = "";
              }}
            />
            <Button type="button" size="sm" onClick={() => choose()}>
              <Upload />
              <span className="hidden sm:inline">Upload files</span>
              <span className="sm:hidden">Upload</span>
            </Button>
            <Options
              album={album}
              settings={() => setSettings(true)}
              rename={() => name("rename", "Rename album", album?.name)}
              remove={() =>
                setPrompt({
                  title: "Delete album?",
                  description: "All files will stay in your library.",
                  label: "Delete album",
                  save: () => mutate("deleteAlbum"),
                })
              }
            />
          </>
        )}
      </div>
      {(error || query.error) && (
        <p role="alert" className="mb-3 text-destructive">
          {error || query.error?.message}
        </p>
      )}
      <div
        className={cn(
          "grid min-w-0 grid-cols-1 items-start gap-5",
          assistant && "lg:grid-cols-[minmax(0,1fr)_21rem] xl:grid-cols-[minmax(0,1fr)_23rem]",
        )}>
        <div className="min-w-0">
          <GalleryView
            picker={!!picker}
            positioned={!!data.positionedMoves}
            sections={sections}
            pending={pending}
            uploads={uploads}
            selected={chosen}
            replace={(ids) => {
              setSelected(ids);
              anchor.current = ids.at(-1) ?? "";
            }}
            show={show}
            onChoose={choose}
            onUpload={add}
            select={(id, shift) => {
              setSelected(selectRange(selectable, chosen, anchor.current, id, shift));
              if (!shift || !anchor.current) anchor.current = id;
            }}
            onMove={(ids, sectionId, before) => {
              if (!busy) void file(sectionId, true, ids, before).catch((error_) => setError(error_.message));
            }}
            onSection={(action, s, index) => {
              if (action === "renameSection") name(action, "Rename section", s.title, s.id);
              else if (action === "deleteSection")
                setPrompt({
                  title: "Remove section?",
                  description: "Its files will move to another section in this album.",
                  label: "Remove section",
                  save: () => mutate(action, { sectionId: s.id }),
                });
              else {
                const sectionIds = sections.map((section) => section.id);
                sectionIds.splice(index + (action === "up" ? -1 : 1), 0, ...sectionIds.splice(index, 1));
                void mutate("reorder", { sectionIds }).catch((error_) => setError(error_.message));
              }
            }}
          />
          {query.hasNextPage && (
            <div className="mt-4 text-center">
              <Button type="button" variant="outline" disabled={query.isFetching} onClick={() => query.fetchNextPage()}>
                Show more
              </Button>
            </div>
          )}
          {album && !picker && (
            <div className="mt-6 flex justify-center">
              <Button
                type="button"
                variant="ghost"
                className="text-muted-foreground"
                onClick={() => name("addSection", "Add section")}>
                <Plus />
                Add section
              </Button>
            </div>
          )}
        </div>
        {assistant && (
          <Assistant
            key={albumId}
            album={album}
            data={data}
            userId={userId}
            refresh={refresh}
            close={() => setAssistant(false)}
          />
        )}
      </div>
      {chosen.length > 0 && (
        <Selection
          album={album}
          albums={data.albums}
          picker={!!picker}
          count={chosen.length}
          busy={busy}
          max={max}
          ready={chosen.every((id) => items.some((i) => i.id === id && i.status === "ready"))}
          clear={clear}
          submit={submit}
          create={newAlbumWithSelection}
          file={file}
          remove={() =>
            setPrompt({
              title: "Remove from album?",
              description: "These files will stay in your library.",
              label: "Remove",
              save: () => mutate("remove", { assetIds: chosen }),
            })
          }
          erase={() =>
            setPrompt({
              title: "Delete selected files?",
              description: "This permanently deletes " + chosen.length + " selected files from every album.",
              label: "Delete files",
              save: () => mutate("deleteFiles", { assetIds: chosen }),
            })
          }
        />
      )}
      {prompt && <Confirm prompt={prompt} close={() => setPrompt(undefined)} />}
      {settings && <Settings data={data} close={() => setSettings(false)} refresh={refresh} />}
      {preview && <Lightbox items={ordered} id={preview} show={show} />}
      {connected && userId && (
        <PartnerLibrary
          userId={userId}
          close={() => setConnected(false)}
          add={attachFiles}
          remaining={max}
          setImporting={picker?.setImporting ?? (() => {})}
        />
      )}
    </div>
  );
}

export function MediaPicker(props: Picker) {
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) props.close();
      }}>
      <DialogContent showCloseButton={false} className="block max-h-[90dvh] overflow-y-auto p-4 sm:max-w-5xl">
        <DialogTitle className="sr-only">Choose media</DialogTitle>
        <DialogDescription className="sr-only">Select files in order</DialogDescription>
        <Library picker={props} />
      </DialogContent>
    </Dialog>
  );
}
