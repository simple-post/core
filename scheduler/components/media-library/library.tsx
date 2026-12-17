"use client";

import { useContext, useEffect, useRef, useState, type ComponentProps } from "react";

import { useRouter } from "next/navigation";

import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Layers3, LoaderCircle, FolderPlus, Plus, Sparkles, Upload, X } from "lucide-react";

import { MediaContext } from "@/components/partner-context";
import { PartnerLibrary, usePartnerStatus } from "@/components/partner-library";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import type { PlanSummary } from "@/lib/media-series/plan";
import { cn } from "@/lib/utils";
import type { MediaFile } from "@/types";

import { AnalysisNotice } from "./analysis";
import { Assistant } from "./assistant";
import { attachMedia, useMediaRequest, type Item, type Shelf } from "./client";
import { AlbumRail, Albums, Confirm, Options, Selection, Settings, type Prompt } from "./controls";
import { DiscoverBar, useDiscovery, initial, type View } from "./discovery";
import { gallerySections, selectRange } from "./gallery";
import { GalleryView, Lightbox } from "./gallery-view";
import { Series } from "./series";
import { api as seriesRequest } from "./series-parts";
import { Studio } from "./studio";
import { useUploads } from "./uploads";

type Picker = ComponentProps<typeof PartnerLibrary> & { postText?: string };
export function Library({ picker }: { picker?: Picker }) {
  const mediaRequest = useMediaRequest();
  const router = useRouter();
  const client = useQueryClient();
  const userId = useContext(MediaContext)?.userId;
  const workspaceId = useContext(MediaContext)?.workspaceId;
  const [albumId, setAlbumId] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const anchor = useRef("");
  const [connected, setConnected] = useState(false);
  const [remote, pickRemote] = useState<{ id: string; name: string }>();

  const [series, setSeries] = useState<Item[]>();
  const [activity, openActivity] = useState<string>();
  function showSeries(id = "") {
    openActivity(id);
    setSeries([]);
  }
  const [assistant, setAssistant] = useState(false);
  const picking = !!picker;
  useEffect(() => {
    if (picking) return;
    const screen = window.matchMedia("(min-width: 1280px)");
    const sync = () => setAssistant(screen.matches);
    sync();
    screen.addEventListener("change", sync);
    return () => screen.removeEventListener("change", sync);
  }, [picking]);
  const [settings, setSettings] = useState(false);
  const [prompt, setPrompt] = useState<Prompt>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [preview, show] = useState("");
  const upload = useRef<HTMLInputElement>(null);
  const destination = useRef("");
  const connection = usePartnerStatus().status.data;
  const linked = useQuery({
    queryKey: ["media-linked", userId, connection?.connection?.id],
    enabled: !picker && !workspaceId && !!connection?.connected,
    queryFn: async () => {
      const response = await fetch("/api/partner-link/library?kind=galleries&limit=5");
      if (!response.ok) throw new Error("Unable to load Simple Photo.");
      const result = await response.json();
      return result.galleries as { id: string; name: string }[];
    },
  });
  const queryKey = ["media-library", userId];
  const history = useQuery({
    queryKey: [...queryKey, "series-notice"],
    queryFn: () => seriesRequest<PlanSummary[]>("status", { workspaceId }),
    enabled: !picker && !!userId && !series,
    retry: false,
    refetchInterval: (state) =>
      state.state.data?.some((s) => s.status === "active" && s.pending?.length) ? 8000 : 120_000,
  });
  const plans = (history.data ?? []).filter((s) => s.status === "active");
  const attention = history.data?.some((p) => p.status === "waiting" || p.status === "failed");
  const [switching, setSwitching] = useState(false);
  const navigationId = useRef(0);
  const shelfOptions = (id: string) => ({
    queryKey: [...queryKey, id],
    staleTime: 15_000,
    gcTime: 5 * 60_000,
    initialPageParam: 0,
    queryFn: ({ pageParam }: { pageParam: number }) =>
      mediaRequest<Shelf>({ action: "list", albumId: id || undefined, offset: pageParam }),
    retry: false,
  });
  const query = useInfiniteQuery({
    ...shelfOptions(albumId),
    getNextPageParam: (last, _pages, offset) =>
      last.items.length > 0 && offset + last.items.length < last.total ? offset + last.items.length : undefined,
    refetchInterval: (q) =>
      q.state.data?.pages.some(
        (data) =>
          data.waiting ||
          (data.consent && data.ai.configured && !!data.coverage?.pending) ||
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
  const [view, setView] = useState<View>(initial);
  const discovery = useDiscovery(userId, view, data?.consent);
  const pagination = discovery.active ? discovery.pages : query;
  const allItems = [
    ...new Map(query.data?.pages.flatMap((page) => page.items.map((i) => [i.id, i] as const))).values(),
  ];
  const items = (discovery.active ? discovery.items : allItems).map((item) => ({
    ...item,
    usage: discovery.counts ? (discovery.counts[item.id] ?? { published: 0, scheduled: 0 }) : undefined,
  }));
  const album = data?.albums.find((a) => a.id === albumId);
  const max = picker?.remaining ?? 35;
  const refresh = () => client.invalidateQueries({ queryKey });
  const uploads = useUploads(allItems);
  const byId = new Map(items.map((item) => [item.id, item]));
  const sections =
    discovery.active && discovery.groups
      ? discovery.groups
          .map((ids, index) => ({
            id: "",
            title: "Match group " + (index + 1),
            files: ids.flatMap((id) => byId.get(id) ?? []),
          }))
          .filter((s) => s.files.length)
      : gallerySections(items, view.assistant ? undefined : album);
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
  async function navigate(id: string, next = initial) {
    // Keep the current shelf mounted until its replacement is ready. A late
    // response must never undo a more recent album or filter choice.
    const request = ++navigationId.current;
    setError("");
    if (id === albumId) {
      setSwitching(false);
    } else {
      setSwitching(true);
      try {
        await client.fetchInfiniteQuery(shelfOptions(id));
      } catch (error_) {
        if (request === navigationId.current) setError((error_ as Error).message);
        return;
      } finally {
        if (request === navigationId.current) setSwitching(false);
      }
      if (request !== navigationId.current) return;
    }
    setView(next);
    setAlbumId(id);
    clear();
    show("");
    setError("");
    if (!picker) window.scrollTo(0, 0);
  }
  function clearAssistantFilter() {
    // The usual search and usage controls span the library. An open album
    // starts unfiltered, even if a usage filter was added to the AI results.
    void navigate(albumId, albumId ? initial : { ...view, assistant: undefined });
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
      const imported = await attachMedia(chosen, workspaceId);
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
    if (switching) return;
    if (discovery.active && files.length > 0) navigate(albumId);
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
  const navigation = {
    album,
    albums: data.albums.filter((a) => !a.series),
    navigate,
    connected: !workspaceId && !!connection?.connected,
    browse: () => setConnected(true),
    create: picker ? undefined : create,
  };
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
        if (switching) return;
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
      <div
        inert={switching && !picker}
        className={cn("mb-3 flex items-center gap-1 sm:mb-4 sm:gap-2", picker && "sticky -top-4 z-20 bg-card py-2")}>
        <h1 className="mr-auto flex min-w-0 items-center gap-3">
          <div className={cn("min-w-0", !picker && "lg:hidden")}>
            <Albums {...navigation} />
          </div>
          {!picker && (
            <span className="hidden truncate text-xl font-semibold tracking-tight lg:block">
              {album?.name ?? "All media"}
            </span>
          )}
          <span className="hidden font-mono text-xs text-muted-foreground sm:inline">
            {discovery.active ? discovery.total : data.total}
          </span>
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
              <Button
                type="button"
                className="hidden sm:inline-flex lg:hidden"
                size="sm"
                variant="ghost"
                onClick={create}>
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
            <Button type="button" variant="outline" size="sm" onClick={() => choose()}>
              <Upload />
              <span className="hidden sm:inline">Upload files</span>
              <span className="sm:hidden">Upload</span>
            </Button>
            {!album?.series && (
              <Button className="hidden px-5 lg:inline-flex" onClick={() => setSeries([])}>
                <Layers3 />
                Create Post Series
              </Button>
            )}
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
      {!picker && (
        <div className="mb-3 flex items-center justify-between gap-2 lg:hidden">
          <Button variant="outline" onClick={() => showSeries()}>
            Series {plans.length > 0 ? String(plans.length) : null}
            {attention && <span className="size-2 rounded-full bg-amber-400" />}
          </Button>
          {!album?.series && (
            <Button onClick={() => setSeries([])}>
              <Layers3 />
              Create Post Series
            </Button>
          )}
        </div>
      )}
      {(error || query.error) && (
        <p role="alert" className="mb-3 text-destructive">
          {error || query.error?.message}
        </p>
      )}
      <div
        className={cn(
          "grid min-w-0 grid-cols-1 items-start gap-3 xl:gap-4",
          !picker &&
            (assistant
              ? "lg:grid-cols-[11rem_minmax(0,1fr)_19rem] xl:grid-cols-[13rem_minmax(0,1fr)_21rem]"
              : "lg:grid-cols-[13rem_minmax(0,1fr)]"),
        )}>
        {!picker && (
          <AlbumRail
            {...navigation}
            related={
              navigation.connected &&
              linked.data?.map((g) => (
                <button
                  type="button"
                  className="block w-full cursor-pointer truncate rounded-lg py-1.5 pr-2 pl-8 text-left text-xs text-muted-foreground hover:bg-muted"
                  key={g.id}
                  onClick={() => {
                    pickRemote(g);
                    setConnected(true);
                  }}>
                  {g.name}
                </button>
              ))
            }>
            <div className="mt-2 border-t px-2 pt-3">
              <div className="mb-1 flex items-center justify-between gap-1 text-xs font-medium text-muted-foreground">
                <span>Series {plans.length > 0 ? plans.length : ""}</span>
                <button
                  type="button"
                  className="cursor-pointer rounded px-1.5 py-1 text-primary hover:bg-muted"
                  onClick={() => showSeries()}>
                  See all {attention ? "•" : ""}
                </button>
              </div>
              {plans.slice(0, 3).map((s) => (
                <button
                  type="button"
                  key={s.id}
                  onClick={() =>
                    s.albumId && data.albums.some((a) => a.id === s.albumId) ? navigate(s.albumId) : showSeries(s.id)
                  }
                  className="flex w-full cursor-pointer items-center gap-2 rounded-lg py-2 text-left hover:bg-muted">
                  <span className="size-1.5 shrink-0 rounded-full bg-primary" />
                  <span className="truncate">{s.name}</span>
                </button>
              ))}
            </div>
          </AlbumRail>
        )}
        <div
          aria-busy={switching}
          className={cn(
            "relative min-w-0",
            !picker && "rounded-2xl border bg-card p-2 sm:p-3 lg:min-h-[calc(100dvh-8.25rem)]",
          )}>
          {switching && (
            <div role="status" className="absolute inset-0 z-20 rounded-[inherit] bg-background/45 backdrop-blur-[2px]">
              <div className="sticky top-1/3 mx-auto flex w-fit max-w-full items-center gap-2 rounded-full border bg-card px-4 py-2 text-sm shadow-lg">
                <LoaderCircle className="size-4 text-primary motion-safe:animate-spin" />
                Loading album…
              </div>
            </div>
          )}
          <div inert={switching}>
            {(!album?.series || discovery.active || picker) && (
              <DiscoverBar
                key={albumId + String(view.suggest) + String(view.query)}
                view={view}
                change={(next) => navigate(next.assistant ? albumId : "", next)}
                consent={data.consent}
                postText={picker?.postText}
              />
            )}
            {!picker && !discovery.active && (
              <AnalysisNotice
                key={albumId}
                data={data}
                albumId={albumId}
                settings={() => setSettings(true)}
                refresh={refresh}
              />
            )}
            {discovery.error && (
              <p className="mb-2 text-sm text-destructive" role="alert">
                {discovery.error.message}{" "}
                <button type="button" onClick={() => navigate("")}>
                  Back to all media
                </button>
              </p>
            )}
            {discovery.active && (
              <div className="mb-3 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span role="status" className="min-w-0 break-words">
                  {discovery.loading
                    ? "Searching…"
                    : view.assistant
                      ? "Assistant matches · " +
                        (data.albums.find((a) => a.id === view.assistant?.albumId)?.name ?? "Album") +
                        " · " +
                        discovery.total
                      : view.filter === "duplicates"
                        ? "Possible duplicates · Review before deleting"
                        : discovery.textOnly && data.consent
                          ? "Text matches only · AI search unavailable"
                          : view.suggest
                            ? "Suggestions for this post"
                            : "Results across all albums"}
                </span>
                <button
                  type="button"
                  onClick={view.assistant ? clearAssistantFilter : () => navigate("")}
                  className="shrink-0 cursor-pointer underline">
                  {view.assistant ? "Clear assistant filter" : "Clear filters"}
                </button>
              </div>
            )}
            {discovery.active && items.length === 0 ? (
              <div role="status" className="p-10 text-center text-muted-foreground">
                {discovery.error ? "" : discovery.loading ? "Finding files…" : "No matching files."}
              </div>
            ) : (
              <Studio
                album={!picker && !discovery.active ? album : undefined}
                ai={!!(data.consent && data.ai.configured)}
                history={showSeries}
                refresh={refresh}>
                {(controls) => (
                  <GalleryView
                    controls={controls}
                    picker={!!picker}
                    positioned={!!data.positionedMoves}
                    sections={sections}
                    pending={discovery.active ? [] : pending}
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
                )}
              </Studio>
            )}
            {pagination.hasNextPage && (
              <div className="mt-4 text-center">
                <Button
                  type="button"
                  variant="outline"
                  disabled={pagination.isFetching}
                  onClick={() => pagination.fetchNextPage()}>
                  Show more
                </Button>
              </div>
            )}
            {album && !picker && !discovery.active && (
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
        </div>
        {assistant && (
          <Assistant
            key={albumId}
            album={album}
            data={data}
            userId={userId}
            refresh={refresh}
            activeFilter={view.assistant}
            onFilter={(match) => {
              if (switching) return;
              if (match) void navigate(albumId, { ...view, assistant: match });
              else clearAssistantFilter();
            }}
            close={() => setAssistant(false)}
          />
        )}
      </div>
      {chosen.length > 0 && (
        <Selection
          series={() => setSeries(chosen.map((id) => items.find((f) => f.id === id)!).filter(Boolean))}
          album={album}
          albums={data.albums}
          picker={!!picker}
          count={chosen.length}
          busy={busy || switching}
          max={max}
          ready={chosen.every((id) => items.some((i) => i.id === id && i.status === "ready"))}
          clear={clear}
          submit={workspaceId && !picker ? undefined : submit}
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
      {series && !picker && (
        <Series
          albums={data.albums}
          albumId={albumId}
          selected={series}
          activity={activity}
          open={(id) => {
            setSeries(undefined);
            openActivity(undefined);
            void refresh().then(() => navigate(id));
          }}
          ai={!!(data.consent && data.ai.configured)}
          close={() => {
            setSeries(undefined);
            openActivity(undefined);
            void refresh();
          }}
        />
      )}
      {prompt && <Confirm prompt={prompt} close={() => setPrompt(undefined)} />}
      {settings && <Settings data={data} close={() => setSettings(false)} refresh={refresh} />}
      {preview && <Lightbox items={ordered} id={preview} show={show} />}
      {connected && userId && (
        <PartnerLibrary
          userId={userId}
          initialGallery={remote}
          imported={
            picker
              ? undefined
              : (id) => {
                  setConnected(false);
                  pickRemote(undefined);
                  void refresh().then(() => navigate(id));
                }
          }
          close={() => {
            setConnected(false);
            pickRemote(undefined);
            void refresh();
          }}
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
