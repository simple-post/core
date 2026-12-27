"use client";

import { useContext, useEffect, useRef, useState, type ComponentProps } from "react";

import { useRouter } from "next/navigation";

import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { History, Layers3, LoaderCircle, FolderPlus, Plus, Sparkles, Upload, X } from "lucide-react";

import { MediaContext } from "@/components/partner-context";
import { type PartnerLibrary, usePartnerStatus } from "@/components/partner-library";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { newPlan, type SavedDays } from "@/lib/media-series/days";
import type { PlanSummary } from "@/lib/media-series/plan";
import { cn } from "@/lib/utils";
import type { MediaFile } from "@/types";

import { AnalysisNotice } from "./analysis";
import { Assistant } from "./assistant";
import { attachMedia, useMediaRequest, type Item, type Shelf } from "./client";
import { AlbumRail, Albums, Confirm, Options, Selection, Settings, type Prompt } from "./controls";
import { usePlanner, seriesStatus } from "./day-planner";
import { DiscoverBar, useDiscovery, initial, type View } from "./discovery";
import { gallerySections, selectRange } from "./gallery";
import { GalleryView, Lightbox } from "./gallery-view";
import { Series, currentSeries, defaults, progressInterval } from "./series";
import { api as seriesRequest } from "./series-parts";
import { Studio } from "./studio";
import { useUploads } from "./uploads";
import { visibleAlbums } from "./visible-albums";

type Picker = ComponentProps<typeof PartnerLibrary> & { postText?: string; attachPdf?: (file: File) => void };
export function Library({ picker }: { picker?: Picker }) {
  const { copy, locale } = useUiCopy();
  const mediaRequest = useMediaRequest();
  const router = useRouter();
  const client = useQueryClient();
  const userId = useContext(MediaContext)?.userId;
  const workspaceId = useContext(MediaContext)?.workspaceId;
  const lastAlbum = useRef("");
  const [albumId, setAlbumId] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const anchor = useRef("");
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
  const queryKey = ["media-library", userId, workspaceId];
  const paired = !workspaceId && !!connection?.connected;
  const live = albumId.startsWith("photo:");
  const linked = useQuery({
    queryKey: [...queryKey, "directory", connection?.connection?.id],
    enabled: paired,
    queryFn: () => mediaRequest<Pick<Shelf, "albums">>({ action: "directory" }),
    retry: false,
  });
  const history = useQuery({
    queryKey: [...queryKey, "series-notice"],
    queryFn: () => seriesRequest<PlanSummary[]>("status", { workspaceId }),
    enabled: !!userId && !series,
    retry: false,
    refetchInterval: (state) => progressInterval(state.state.data),
  });
  const previousRuns = useRef<PlanSummary[]>([]);
  useEffect(() => {
    if (!history.data) return;
    if (history.data.some((s) => previousRuns.current.some((old) => old.id === s.id && s.count > old.count))) {
      void client.invalidateQueries({ queryKey: ["posts"] });
    }
    previousRuns.current = history.data;
  }, [history.data, client]);
  const plans = (history.data ?? []).filter((s) => currentSeries(s));
  const attention = history.data?.some((p) => p.status === "waiting" || p.status === "failed");
  const [switching, setSwitching] = useState(false);
  const navigationId = useRef(0);
  const shelfOptions = (id: string) => ({
    queryKey: [...queryKey, "shelf", id, id.startsWith("photo:") ? connection?.connection?.id : null],
    staleTime: id.startsWith("photo:") ? 1500 : 15_000,
    gcTime: 5 * 60_000,
    initialPageParam: 0,
    getNextPageParam: (last: Shelf, _pages: Shelf[], offset: number) =>
      last.items.length > 0 && offset + last.items.length < last.total ? offset + last.items.length : undefined,
    refetchOnWindowFocus: false,
    queryFn: ({ pageParam }: { pageParam: number }) =>
      mediaRequest<Shelf>({ action: "list", albumId: id || undefined, offset: pageParam, galleryOrder: !!id }),
    retry: false,
  });
  const query = useInfiniteQuery({
    ...shelfOptions(albumId),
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
  const privateShelf = useInfiniteQuery({
    ...shelfOptions(""),
    enabled: live,
  });
  const data = query.data?.pages[0];
  const localData = live ? privateShelf.data?.pages[0] : data;
  const directories = [...(localData?.albums ?? []), ...(paired ? ((live ? data : linked.data)?.albums ?? []) : [])];
  const visible = visibleAlbums(directories, history.data ?? [], albumId);
  const unattached = plans.filter(
    (plan) => !plan.albumId || (!plan.albumId.startsWith("days:") && !directories.some((a) => a.id === plan.albumId)),
  );

  const [view, setView] = useState<View>(initial);
  const discovery = useDiscovery(userId, view, data?.consent, live ? albumId : undefined);
  const pagination = discovery.active ? discovery.pages : query;
  // An album is a single ordered canvas. Only the active query fetches the
  // next batch, and errors require an explicit retry. The flat All media feed
  // keeps its user-controlled pagination.
  const { fetchNextPage, hasNextPage, isFetching, isError } = pagination;
  const moreInAlbum = (!!albumId || !!view.assistant) && !!hasNextPage;
  useEffect(() => {
    if (moreInAlbum && !isFetching && !isError && !switching) void fetchNextPage({ cancelRefetch: false });
  }, [moreInAlbum, isFetching, isError, switching, fetchNextPage, pagination.data?.pages.length, albumId]);
  const allItems = [
    ...new Map(query.data?.pages.flatMap((page) => page.items.map((i) => [i.id, i] as const))).values(),
  ];
  const items = (discovery.active ? discovery.items : allItems).map((item) => ({
    ...item,
    usage: discovery.counts
      ? { ...(discovery.counts[item.id] ?? { published: 0, scheduled: 0 }), drafts: discovery.drafts?.[item.id] }
      : undefined,
  }));
  const album = data?.albums.find((a) => a.id === albumId);
  const max = picker?.remaining ?? 35;
  const refresh = () => client.invalidateQueries({ queryKey: ["media-library", userId] });
  const uploads = useUploads(allItems);
  const byId = new Map(items.map((item) => [item.id, item]));
  const planner = usePlanner(
    allItems,
    !picker,
    showSeries,
    !!(data?.consent && data.ai.configured),
    history.data ?? [],
    setPrompt,
  );
  const sections =
    planner.sections ??
    (discovery.active && discovery.groups
      ? discovery.groups
          .map((ids, index) => ({
            id: "",
            title: copy("Match group {{number, number}}", { number: index + 1 }),
            files: ids.flatMap((id) => byId.get(id) ?? []),
          }))
          .filter((s) => s.files.length)
      : gallerySections(items, discovery.active ? undefined : album));
  const waitingSections = new Set(
    !discovery.active && moreInAlbum ? album?.sections.filter((s) => s._count.sectionAssets > 0).map((s) => s.id) : [],
  );
  const ordered = sections.flatMap((s) => s.files);
  const selectable = ordered
    .filter((i) => i.status !== "processing" && (!picker || i.status === "ready"))
    .map((i) => i.id);
  const available = new Set(selectable);
  const chosen = selected.filter((id) => available.has(id));
  function createSeries() {
    // Respect explicit selections and the assistant’s visible matches.
    if (chosen.length === 0 && discovery.active && (discovery.loading || hasNextPage || discovery.error)) {
      setError(copy("Select the photos you want or finish loading the matches first."));
      return;
    }
    const candidates =
      chosen.length > 0
        ? chosen.map((id) => byId.get(id)!)
        : discovery.active
          ? ordered.filter(
              (i) => i.status === "ready" && ["image/jpeg", "image/png", "image/webp"].includes(i.mimeType),
            )
          : [];
    if (candidates.length === 0 && discovery.active) {
      setError(copy("Choose ready photos or clear the current filter first."));
      return;
    }
    if (
      candidates.some((i) => i.status !== "ready" || !["image/jpeg", "image/png", "image/webp"].includes(i.mimeType))
    ) {
      setError(copy("For a post series, select ready JPEG, PNG or WebP photos."));
      return;
    }
    setError("");
    setSeries([...new Map(candidates.map((item) => [item.id, item])).values()]);
  }
  function clear() {
    setSelected([]);
    anchor.current = "";
  }
  async function fromAssistant(source: NonNullable<typeof album>, groups: string[][], job: string) {
    // An answer in conversation history reopens the same saved draft, even after edits.
    const bytes = new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(JSON.stringify([userId, workspaceId, source.id, job])),
      ),
    );
    const hex = Array.from(bytes.slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
    const id =
      "days:" + [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
    const start = defaults();
    const existing = planner.drafts.find((d) => d.id === id);
    const draft =
      existing ??
      (await seriesRequest<SavedDays>("daySave", {
        workspaceId: workspaceId ?? null,
        id,
        revision: 0,
        originJob: job,
        plan: newPlan(source.name, source.id, start.zone, start.first, groups, !!workspaceId),
      }));
    await begin(draft);
  }
  async function begin(draft: SavedDays) {
    if (planner.active && planner.draft.id === draft.id) {
      setSeries(undefined);
      openActivity(undefined);
      return;
    }
    if (!(await navigate(draft.plan.albumId))) {
      setSeries(undefined);
      openActivity(undefined);
      return;
    }
    setSeries(undefined);
    openActivity(undefined);
    planner.open(draft);
  }
  async function navigate(id: string, next = initial) {
    if (planner.active && !(await planner.leave())) return false;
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
        if (request === navigationId.current) setError(copy((error_ as Error).message));
        return;
      } finally {
        if (request === navigationId.current) setSwitching(false);
      }
      if (request !== navigationId.current) return;
    }
    setView(next);
    if (id || next === initial) lastAlbum.current = id;
    setAlbumId(id);
    clear();
    show("");
    setError("");
    if (!picker) window.scrollTo(0, 0);
    return true;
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
      label: value ? copy("Save") : action === "createAlbum" ? copy("Create album") : title,
      save: (next) => mutate(action, { title: next, sectionId, requestKey }),
    });
  }
  function file(sectionId: string, move: boolean, assetIds = chosen, beforeAssetId?: string) {
    const target = data?.albums.find((a) => a.sections.some((s) => s.id === sectionId));
    if (!target) throw new Error(copy("Choose a destination."));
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
      title: copy("New album"),
      value: "",
      label: copy("Create and add"),
      save: async (title) => {
        const { galleryId } = await mediaRequest<{ galleryId: string }>({
          action: "createAlbum",
          title,
          requestKey,
          albumId: live ? albumId : undefined,
        });
        // Read the new draft's actual version before filing. Replaying a lost
        // response must reuse the album, never create a second one.
        const result = await mediaRequest<Shelf>({ action: "list", albumId: galleryId });
        const target = result.albums.find((a) => a.id === galleryId);
        if (!target) throw new Error(copy("Refresh the library to see the new album."));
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
      setError(copy((error_ as Error).message));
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
    if (data && !picker)
      uploads.add(files, live ? !!data.consent : data.consent, albumId || undefined, sectionId || undefined);
  }
  if (!data)
    return (
      <div className="p-6 text-sm">
        {query.error?.message ?? copy("Loading media…")}
        {query.isError && <Button onClick={() => query.refetch()}>{copy("Retry")}</Button>}
        {picker && (
          <Button variant="ghost" onClick={() => picker.close()}>
            {copy("Cancel")}
          </Button>
        )}
      </div>
    );
  if (albumId && !album)
    return (
      <Button variant="ghost" onClick={() => navigate("")}>
        {copy("Back to All media")}
      </Button>
    );
  const pending = picker
    ? []
    : uploads.tasks.filter((t) => !album || t.albumId === album.id || (!t.albumId && album.unsorted));
  const create = chosen.length > 0 ? newAlbumWithSelection : () => name("createAlbum", copy("New album"));
  const navigation = {
    album,
    albums: visible,
    navigate,
    create: picker ? undefined : create,
  };
  return (
    <div
      className="min-w-0 text-sm"
      role="region"
      aria-label={copy("Media library")}
      onKeyDown={(e) => {
        if (
          e.target instanceof HTMLElement &&
          (!e.currentTarget.contains(e.target) || e.target.closest("input,textarea,select,aside,[role=menu]"))
        )
          return;
        if (switching || planner.active) return;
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
              {album?.name ?? copy("All media")}
            </span>
          )}
          {album?.connected && (
            <span
              title={copy("Edits are saved to the original gallery")}
              className="hidden shrink-0 rounded bg-muted px-2 py-1 text-xs font-medium text-muted-foreground sm:inline">
              Simple Photo
            </span>
          )}
          <span className="hidden font-mono text-xs text-muted-foreground sm:inline">
            {new Intl.NumberFormat(locale).format(discovery.active ? discovery.total : data.total)}
          </span>
        </h1>
        {picker?.attachPdf && (
          <Button asChild size="sm" variant="outline">
            <label className="relative cursor-pointer">
              <Upload /> {copy("LinkedIn PDF")}
              <input
                type="file"
                accept=".pdf,application/pdf"
                aria-label={copy("LinkedIn PDF")}
                className="absolute inset-0 w-full cursor-pointer opacity-0"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) picker.attachPdf?.(file);
                }}
              />
            </label>
          </Button>
        )}
        {picker && (
          <Button
            aria-label={copy("Close picker")}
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
                {copy("New album")}
              </Button>
            )}
            <Button
              type="button"
              className="px-2 sm:px-3"
              size="sm"
              variant={assistant ? "secondary" : "ghost"}
              aria-label={copy("Assistant")}
              aria-expanded={assistant}
              onClick={() => setAssistant(!assistant)}>
              <Sparkles />
              <span className="hidden sm:inline">{copy("Assistant")}</span>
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
              <span className="hidden sm:inline">{copy("Upload files")}</span>
              <span className="sm:hidden">{copy("Upload")}</span>
            </Button>
            {!planner.active && !album?.series && (
              <Button className="hidden px-5 lg:inline-flex" onClick={createSeries}>
                <Layers3 />
                {copy("Create Post Series")}
              </Button>
            )}
            <Button
              className="size-8 lg:hidden"
              size="icon"
              variant="ghost"
              aria-label={copy("Series history")}
              title={copy("Series history")}
              onClick={() => showSeries()}>
              <History className="size-4" />
            </Button>
            {!planner.active && (
              <Options
                album={album}
                settings={() => setSettings(true)}
                rename={() => name("rename", copy("Rename album"), album?.name)}
                remove={() =>
                  setPrompt({
                    title: copy("Delete album?"),
                    description: album?.connected
                      ? copy(
                          "This deletes the original Simple Photo gallery and its public link. The files stay in Simple Photo.",
                        )
                      : copy("All files will stay in your library."),
                    label: copy("Delete album"),
                    save: () => mutate("deleteAlbum", { galleryName: album?.name }),
                  })
                }
              />
            )}
          </>
        )}
      </div>
      {!planner.active && !picker && !album?.series && (
        <div className="mb-3 flex justify-end lg:hidden">
          <Button onClick={createSeries}>
            <Layers3 />
            {copy("Create Post Series")}
          </Button>
        </div>
      )}
      {!picker &&
        !planner.active &&
        planner.drafts
          .filter((d) => {
            const p = plans.find((p) => p.id === d.runId);
            return p?.status === "active" || p?.status === "failed" || (!d.runId && d.stages?.some(Boolean));
          })
          .map((d) => (
            <button
              type="button"
              className="mb-2 flex w-full items-center gap-2 rounded-lg border p-2 text-sm lg:hidden"
              key={d.id}
              onClick={() => begin(d)}>
              <Layers3 className="size-4 text-primary" />
              <span className="truncate">{d.plan.name}</span>
              <span className="ml-auto shrink-0">
                {seriesStatus(
                  d,
                  plans.find((p) => p.id === d.runId),
                  copy,
                )}
              </span>
            </button>
          ))}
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
          <AlbumRail {...navigation} history={() => showSeries()} attention={attention}>
            {paired && linked.isError && (
              <button
                type="button"
                className="cursor-pointer px-2 py-1 text-xs text-destructive"
                onClick={() => linked.refetch()}>
                {copy("Retry Simple Photo")}
              </button>
            )}
            {planner.drafts
              .filter((d) => !d.runId || plans.some((p) => p.id === d.runId))
              .map((d) => (
                <button
                  key={d.id}
                  type="button"
                  className="flex min-w-0 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-sm hover:bg-muted aria-[current=page]:bg-muted"
                  aria-current={planner.draft?.id === d.id ? "page" : undefined}
                  onClick={() => begin(d)}>
                  <Layers3 className="size-4 shrink-0 text-primary" />
                  <span className="grid min-w-0 text-left">
                    <span className="truncate">{d.plan.name}</span>
                    <span className="text-xs text-muted-foreground">
                      {seriesStatus(
                        d,
                        plans.find((p) => p.id === d.runId),
                        copy,
                      )}
                    </span>
                  </span>
                </button>
              ))}
            {unattached.map((plan) => (
              <button
                type="button"
                key={plan.id}
                className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-sm hover:bg-muted"
                onClick={() => showSeries(plan.id)}>
                <Layers3 className="size-4 shrink-0 text-primary" />
                <span className="truncate">{plan.name}</span>
              </button>
            ))}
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
                {copy("Loading album…")}
              </div>
            </div>
          )}
          <div inert={switching}>
            {planner.bar}
            {planner.listError && <p role="alert">{planner.listError}</p>}
            {moreInAlbum && (
              <div role="status" className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
                {isError ? (
                  <Button type="button" variant="outline" size="sm" onClick={() => void fetchNextPage()}>
                    {copy("Retry loading photos")}
                  </Button>
                ) : (
                  <LoaderCircle className="size-3 motion-safe:animate-spin" />
                )}
                {copy("{{loaded, number}} of {{total, number}} loaded", {
                  loaded: items.length,
                  total: discovery.active ? discovery.total : data.total,
                })}
              </div>
            )}
            {!planner.active && (!album?.series || discovery.active || picker) && (
              <DiscoverBar
                key={albumId + String(view.suggest) + String(view.query)}
                view={view}
                change={(next) => navigate(next.assistant || live ? albumId : "", next)}
                consent={data.consent}
                postText={picker?.postText}
              />
            )}
            {!picker &&
              (!assistant || !albumId) &&
              ((!planner.active && !discovery.active) || !!data.coverage?.pending) &&
              (!live || data.consent) && (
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
                  {copy("Back to all media")}
                </button>
              </p>
            )}
            {discovery.active && (
              <div className="mb-3 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span role="status" className="min-w-0 break-words">
                  {discovery.loading
                    ? copy("Searching…")
                    : view.assistant
                      ? copy("Assistant matches · {{album}} · {{total, number}}", {
                          album: data.albums.find((a) => a.id === view.assistant?.albumId)?.name ?? copy("Album"),
                          total: discovery.total,
                        })
                      : view.filter === "duplicates"
                        ? copy("Possible duplicates · Review before deleting")
                        : discovery.textOnly && data.consent
                          ? copy("Text matches only · AI search unavailable")
                          : view.suggest
                            ? copy("Suggestions for this post")
                            : copy("Results across all albums")}
                </span>
                <button
                  type="button"
                  onClick={view.assistant ? clearAssistantFilter : () => navigate(live ? albumId : "")}
                  className="shrink-0 cursor-pointer underline">
                  {view.assistant ? copy("Clear assistant filter") : copy("Clear filters")}
                </button>
              </div>
            )}
            {discovery.active && items.length === 0 ? (
              <div role="status" className="p-10 text-center text-muted-foreground">
                {discovery.error ? "" : discovery.loading ? copy("Finding files…") : copy("No matching files.")}
              </div>
            ) : (
              <Studio
                albums={directories}
                album={!picker && !discovery.active ? album : undefined}
                ai={!!(data.consent && data.ai.configured)}
                history={showSeries}
                refresh={refresh}>
                {(controls) => (
                  <GalleryView
                    waitingSections={waitingSections}
                    loadFailed={isError}
                    marks={planner.markers}
                    editing={!!planner.busy}
                    controls={planner.controls ?? controls}
                    picker={!!picker || planner.active}
                    positioned={!!data.positionedMoves}
                    sections={sections}
                    pending={discovery.active || planner.preview ? [] : pending}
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
                      if (planner.active) return planner.select(id);
                      setSelected(selectRange(selectable, chosen, anchor.current, id, shift));
                      if (!shift || !anchor.current) anchor.current = id;
                    }}
                    onMove={(ids, sectionId, before) => {
                      if (!busy)
                        void file(sectionId, true, ids, before).catch((error_) => setError(copy(error_.message)));
                    }}
                    onSection={(action, s, index) => {
                      if (action === "renameSection") name(action, copy("Rename section"), s.title, s.id);
                      else if (action === "deleteSection")
                        setPrompt({
                          title: copy("Remove section?"),
                          description: copy("Its files will move to another section in this album."),
                          label: copy("Remove section"),
                          save: () => mutate(action, { sectionId: s.id }),
                        });
                      else {
                        const sectionIds = sections.map((section) => section.id);
                        sectionIds.splice(index + (action === "up" ? -1 : 1), 0, ...sectionIds.splice(index, 1));
                        void mutate("reorder", { sectionIds }).catch((error_) => setError(copy(error_.message)));
                      }
                    }}
                  />
                )}
              </Studio>
            )}
            {pagination.hasNextPage && !moreInAlbum && (
              <div className="mt-4 text-center">
                <Button
                  type="button"
                  variant="outline"
                  disabled={pagination.isFetching}
                  onClick={() => pagination.fetchNextPage()}>
                  {isError ? copy("Retry loading photos") : copy("Show more")}
                </Button>
              </div>
            )}
            {!planner.active && album && !picker && !discovery.active && (
              <div className="mt-6 flex justify-center">
                <Button
                  type="button"
                  variant="ghost"
                  className="text-muted-foreground"
                  onClick={() => name("addSection", copy("Add section"))}>
                  <Plus />
                  {copy("Add section")}
                </Button>
              </div>
            )}
          </div>
        </div>
        {assistant && (
          <Assistant
            planner={planner.chat}
            key={albumId}
            album={album}
            data={data}
            userId={userId}
            refresh={refresh}
            activeFilter={view.assistant}
            onDraft={!picker && !planner.active ? fromAssistant : undefined}
            onSeries={
              !picker && !album?.series && !moreInAlbum && !discovery.loading && !discovery.error && ordered.length > 0
                ? createSeries
                : undefined
            }
            onFilter={(match) => {
              if (switching) return;
              if (match) void navigate(albumId, { ...view, assistant: match });
              else clearAssistantFilter();
            }}
            close={() => setAssistant(false)}
          />
        )}
      </div>
      {!planner.active && chosen.length > 0 && (
        <Selection
          series={createSeries}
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
              title: copy("Remove from album?"),
              description: copy("These files will stay in your library."),
              label: copy("Remove"),
              save: () => mutate("remove", { assetIds: chosen }),
            })
          }
          erase={() =>
            setPrompt({
              title: copy("Delete selected files?"),
              description: copy("This permanently deletes {{count, number}} selected files from every album.", {
                count: chosen.length,
              }),
              label: copy("Delete files"),
              save: () => mutate("deleteFiles", { assetIds: chosen }),
            })
          }
        />
      )}
      {series && !picker && (
        <Series
          drafts={planner.drafts}
          begin={begin}
          albums={directories}
          albumId={view.assistant?.albumId ?? (albumId || lastAlbum.current)}
          selected={series}
          activity={activity}
          open={(id) => {
            setSeries(undefined);
            openActivity(undefined);
            void navigate(id);
          }}
          close={() => {
            setSeries(undefined);
            openActivity(undefined);
          }}
        />
      )}
      {prompt && <Confirm prompt={prompt} close={() => setPrompt(undefined)} />}
      {settings && localData && <Settings data={localData} close={() => setSettings(false)} refresh={refresh} />}
      {preview && <Lightbox items={ordered} id={preview} show={show} />}
    </div>
  );
}

export function MediaPicker(props: Picker) {
  const { copy } = useUiCopy();
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) props.close();
      }}>
      <DialogContent showCloseButton={false} className="block max-h-[90dvh] overflow-y-auto p-4 sm:max-w-5xl">
        <DialogTitle className="sr-only">{copy("Choose media")}</DialogTitle>
        <DialogDescription className="sr-only">{copy("Select files in order")}</DialogDescription>
        <Library picker={props} />
      </DialogContent>
    </Dialog>
  );
}
