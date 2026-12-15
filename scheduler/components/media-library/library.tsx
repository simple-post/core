"use client";
import { useContext, useRef, useState, type ComponentProps } from "react";

import { useRouter } from "next/navigation";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Check, Eye, Folder, Images, Upload, Video } from "lucide-react";

import { MediaContext } from "@/components/partner-context";
import {
  usePartnerStatus,
  PartnerLibrary,
  PartnerLibraryButton,
  PartnerSettingsLink,
} from "@/components/partner-library";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import type { MediaFile } from "@/types";

import { Assistant } from "./assistant";
import { attachMedia, mediaRequest, saveToMedia, type Shelf, type Item } from "./client";

type Picker = ComponentProps<typeof PartnerLibrary>;
export function Library({ picker }: { picker?: Picker }) {
  const router = useRouter(),
    client = useQueryClient();
  const userId = useContext(MediaContext)?.userId;
  const [albumId, select] = useState(""),
    [selected, set] = useState<string[]>([]),
    [destination, choose] = useState(""),
    [connected, open] = useState(false);
  const [offset, page] = useState(0),
    [busy, wait] = useState(""),
    [error, fail] = useState(""),
    [preview, show] = useState<Item>();
  const upload = useRef<HTMLInputElement>(null);
  const connection = usePartnerStatus().status.data;
  const connectionId = connection?.connected ? connection.connection?.id : null;
  const sharing = useQuery({
    queryKey: ["media-sharing", connectionId],
    enabled: !!connectionId && !picker,
    queryFn: () => mediaRequest<{ enabled: boolean }>({ action: "share", connectionId }),
  });
  const queryKey = ["media-library", userId];
  const query = useQuery({
    queryKey: [...queryKey, albumId, offset],
    queryFn: () => mediaRequest<Shelf>({ action: "list", albumId: albumId || undefined, offset }),
    retry: false,
    refetchInterval: (q) => {
      const data = q.state.data;
      return data?.waiting ||
        data?.items.some(
          (i) =>
            i.status === "processing" ||
            (data.ai.configured &&
              data.ai.monthlyRemaining > 0 &&
              (i.pending || ["queued", "processing"].includes(i.analysis?.status ?? ""))),
        )
        ? 4000
        : false;
    },
  });
  const data = query.data;
  const album = data?.albums.find((a) => a.id === albumId);
  const max = picker?.remaining ?? 35;
  const refresh = () => client.invalidateQueries({ queryKey });
  function changePage(next: number) {
    page(next);
    set([]);
    choose("");
    show(undefined);
  }
  function navigate(key: string) {
    select(key);
    changePage(0);
    fail("");
  }
  async function perform(task: () => Promise<void>) {
    if (busy) return;
    wait("Working…");
    fail("");
    try {
      await task();
    } catch (error_) {
      fail((error_ as Error).message);
    } finally {
      wait("");
      void refresh();
    }
  }
  function edit(action: string, extra: Record<string, unknown> = {}) {
    void perform(async () => {
      const result = await mediaRequest<{ galleryId?: string }>({ action, albumId, version: album?.version, ...extra });
      if (action === "createAlbum" && result.galleryId) navigate(result.galleryId);
      if (action === "deleteAlbum") navigate("");
      set([]);
    });
  }
  function title(action: string, old = "", sectionId?: string) {
    const next = window.prompt(action.toLowerCase().includes("section") ? "Section name" : "Album name", old)?.trim();
    if (next) edit(action, { title: next, sectionId, requestKey: crypto.randomUUID() });
  }
  function file(sectionId: string, move: boolean, assetIds = selected) {
    const target = data?.albums.find((a) => a.sections.some((s) => s.id === sectionId));
    if (target)
      edit("file", {
        sectionId,
        assetIds,
        albumId: target.id,
        version: target.version,
        ...(move && album ? { from: albumId, fromVersion: album.version } : {}),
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
  function submit() {
    void perform(async () => {
      picker?.setImporting(true);
      try {
        const imported = await attachMedia(selected);
        attachFiles(imported.media);
      } finally {
        picker?.setImporting(false);
      }
    });
  }
  function uploadFiles(files: File[]) {
    void perform(async () => {
      const errors: string[] = [];
      for (const [index, f] of files.entries()) {
        wait("Uploading " + (index + 1) + " of " + files.length);
        try {
          await saveToMedia(f, albumId || undefined);
        } catch (error_) {
          errors.push(f.name + " — " + (error_ as Error).message);
        }
      }
      if (errors.length > 0) fail(errors.join(" · "));
    });
  }
  if (!data)
    return (
      <div className="p-6 text-sm">
        {query.error?.message ?? "Loading media…"}
        {query.isError && (
          <Button type="button" onClick={() => query.refetch()}>
            Retry
          </Button>
        )}
      </div>
    );
  const sections = album?.sections ?? [{ id: "", title: "" }];
  function reorder(index: number, step: number) {
    const sectionIds = sections.map((s) => s.id);
    sectionIds.splice(index + step, 0, ...sectionIds.splice(index, 1));
    edit("reorder", { sectionIds });
  }
  return (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-auto">
          <h1 className="text-xl font-semibold">{picker ? "Choose from Media" : "Media"}</h1>
          <p className="text-xs text-muted-foreground">
            {Math.ceil(data.storageBytes / 1_048_576)} / {data.storageMiB} MiB · {data.ai.monthlyRemaining} AI analyses
            left this month
          </p>
        </div>
        {!picker && (
          <>
            <Button type="button" variant="outline" onClick={() => title("createAlbum")}>
              New album
            </Button>
            <input
              hidden
              type="file"
              multiple
              accept="image/*,video/*"
              ref={upload}
              onChange={(e) => {
                uploadFiles([...(e.target.files ?? [])]);
                e.target.value = "";
              }}
            />
            <Button type="button" disabled={!!busy} onClick={() => upload.current?.click()}>
              <Upload className="size-4" />
              Upload files
            </Button>
          </>
        )}
      </div>
      {!picker && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted/50 px-3 py-2 text-xs">
          <span className="mr-auto">
            {data.consent
              ? "AI analysis enabled for new uploads."
              : data.consent === false
                ? "AI analysis is off."
                : "Allow AI providers to analyze photos and sampled video frames for descriptions and sorting?"}{" "}
            100 MiB per file.
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!!busy}
            onClick={() => edit("consent", { enabled: !data.consent })}>
            {data.consent ? "Turn off" : "Enable AI"}
          </Button>
          {data.consent === null && (
            <Button type="button" size="sm" variant="ghost" onClick={() => edit("consent", { enabled: false })}>
              Skip
            </Button>
          )}
        </div>
      )}
      <div className="grid gap-5 md:grid-cols-[11rem_minmax(0,1fr)]">
        <aside className="flex max-w-full gap-1 overflow-x-auto md:flex-col">
          {[{ id: "", name: "All media" }, ...data.albums].map((a) => (
            <button
              type="button"
              key={a.id}
              onClick={() => navigate(a.id)}
              className={
                "flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-left " +
                (a.id === albumId ? "bg-muted font-medium" : "hover:bg-muted/50")
              }>
              {a.id ? <Folder className="size-4 shrink-0" /> : <Images className="size-4 shrink-0" />}
              <span className="truncate">{a.name}</span>
            </button>
          ))}
          <PartnerLibraryButton showLabel disabled={!!busy} open={() => open(true)} />
        </aside>
        <div
          className="min-w-0 space-y-3"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            if (!picker && e.dataTransfer.files.length > 0) uploadFiles([...e.dataTransfer.files]);
          }}>
          <div className="flex flex-wrap items-center gap-2">
            <strong className="mr-auto">
              {album?.name ?? "All media"} · {data.total}
            </strong>
            {!picker && album && (
              <>
                {!album.unsorted && (
                  <>
                    <Button type="button" size="sm" variant="ghost" onClick={() => title("rename", album.name)}>
                      Rename
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => window.confirm("Remove this album and keep all files?") && edit("deleteAlbum")}>
                      Delete album
                    </Button>
                  </>
                )}
                <Button type="button" size="sm" variant="outline" onClick={() => title("addSection")}>
                  Add section
                </Button>
              </>
            )}
          </div>
          {album && data.consent && !picker && <Assistant key={album.id} album={album} refresh={refresh} />}
          {busy && <p role="status">{busy}</p>}
          {(error || query.error) && (
            <p role="alert" className="text-destructive">
              {error || query.error?.message}
            </p>
          )}
          {selected.length > 0 && (
            <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 rounded-lg border bg-background p-2 shadow-sm">
              <button type="button" className="mr-auto" onClick={() => set([])}>
                {selected.length} selected ×
              </button>
              {!picker && (
                <>
                  <select
                    className="max-w-40 rounded border bg-background p-2"
                    aria-label="Destination"
                    value={destination}
                    onChange={(e) => choose(e.target.value)}>
                    <option value="">File in…</option>
                    {data.albums
                      .filter((a) => !a.unsorted || a.id === albumId)
                      .map((a) => (
                        <optgroup key={a.id} label={a.name}>
                          {a.sections.map((s) => (
                            <option key={s.id} value={s.id}>
                              {a.name} / {s.title || "Main"}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                  </select>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!destination}
                    onClick={() => file(destination, false)}>
                    Add
                  </Button>
                  {album && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!destination}
                      onClick={() => file(destination, true)}>
                      Move
                    </Button>
                  )}
                  {album && !album.unsorted && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => edit("remove", { assetIds: selected })}>
                      Remove
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      window.confirm("Permanently delete " + selected.length + " files from all albums?") &&
                      edit("deleteFiles", { assetIds: selected })
                    }>
                    Delete
                  </Button>
                </>
              )}
              <Button
                type="button"
                size="sm"
                disabled={
                  !!busy ||
                  selected.length > max ||
                  selected.some((id) => !data.items.some((i) => i.id === id && i.status === "ready"))
                }
                onClick={submit}>
                {picker ? "Attach" : "Use in post"} {selected.length > max ? "(max " + max + ")" : ""}
              </Button>
            </div>
          )}
          {!data.total && (
            <div className="rounded-xl border border-dashed p-10 text-center text-muted-foreground">
              {picker ? "No files here yet." : "Drop photos or videos here to upload."}
            </div>
          )}
          {sections.map((s, index) => {
            const order = (i: Item) => i.memberships.find((m) => m.sectionId === s.id)?.order ?? -1;
            const files = s.id
              ? data.items.filter((i) => order(i) >= 0).sort((a, b) => order(a) - order(b))
              : data.items;
            return (
              <section
                key={s.id}
                className="min-h-12"
                onDrop={(e) => {
                  const key = e.dataTransfer.getData("application/x-simplepost-item");
                  if (key && s.id && !picker) {
                    e.preventDefault();
                    file(s.id, true, selected.includes(key) ? selected : [key]);
                  }
                }}>
                {s.id && (
                  <div className="flex items-center gap-2 py-2">
                    <span className="mr-auto font-medium">{s.title || "Main"}</span>
                    {!picker && (
                      <>
                        <button type="button" onClick={() => title("renameSection", s.title, s.id)}>
                          Rename
                        </button>
                        {sections.length > 1 && (
                          <>
                            <button
                              type="button"
                              aria-label="Move up"
                              disabled={!index}
                              onClick={() => reorder(index, -1)}>
                              <ArrowUp className="size-4" />
                            </button>
                            <button
                              type="button"
                              aria-label="Move down"
                              disabled={index === sections.length - 1}
                              onClick={() => reorder(index, 1)}>
                              <ArrowDown className="size-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                window.confirm("Remove this section and move its files to another section?") &&
                                edit("deleteSection", { sectionId: s.id })
                              }>
                              Remove
                            </button>
                          </>
                        )}
                      </>
                    )}
                  </div>
                )}
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-5">
                  {files.map((item) => (
                    <div key={item.id} className="relative min-w-0">
                      <button
                        type="button"
                        disabled={item.status === "processing" || (!!picker && item.status !== "ready")}
                        draggable={!picker}
                        onDragStart={(e) => e.dataTransfer.setData("application/x-simplepost-item", item.id)}
                        aria-pressed={selected.includes(item.id)}
                        className="relative aspect-square w-full overflow-hidden rounded-lg border bg-muted aria-pressed:ring-2 aria-pressed:ring-primary"
                        onClick={() =>
                          set((old) => (old.includes(item.id) ? old.filter((k) => k !== item.id) : [...old, item.id]))
                        }>
                        {item.thumbnailUrl ? (
                          <img
                            alt={item.name}
                            src={item.thumbnailUrl}
                            loading="lazy"
                            className="size-full object-cover"
                          />
                        ) : (
                          item.status
                        )}
                        {item.mimeType?.startsWith("video") && (
                          <Video className="absolute bottom-1 left-1 size-5 rounded bg-black/60 p-0.5 text-white" />
                        )}
                        {selected.includes(item.id) && (
                          <span className="absolute left-1 top-1 flex items-center rounded-full bg-primary px-2 text-primary-foreground">
                            <Check className="size-3" />
                            {selected.indexOf(item.id) + 1}
                          </span>
                        )}
                      </button>
                      <button
                        type="button"
                        aria-label={"Preview " + item.name}
                        onClick={() => show(item)}
                        className="absolute right-1 top-1 rounded-full bg-black/60 p-1.5 text-white">
                        <Eye className="size-4" />
                      </button>
                      <p className="truncate text-xs">{item.name}</p>
                      {item.pending || item.analysis ? (
                        <small className="text-muted-foreground">
                          AI · {item.pending ? "queued" : item.analysis?.status}
                        </small>
                      ) : null}
                    </div>
                  ))}
                </div>
              </section>
            );
          })}
          {data.total > 100 && (
            <div className="flex justify-between">
              <button type="button" disabled={!offset} onClick={() => changePage(offset - 100)}>
                Previous
              </button>
              {offset + 1}–{Math.min(data.total, offset + 100)}
              <button type="button" disabled={offset + 100 >= data.total} onClick={() => changePage(offset + 100)}>
                Next
              </button>
            </div>
          )}
        </div>
      </div>
      {!picker && <PartnerSettingsLink />}
      {!picker && connectionId && sharing.data && (
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={sharing.data.enabled}
            onChange={(e) => {
              const enabled = e.target.checked;
              void perform(async () => {
                await mediaRequest({ action: "share", connectionId, enabled });
                await sharing.refetch();
              });
            }}
          />
          Allow the connected Simple Photo account to browse and copy my SimplePost media
        </label>
      )}
      {preview && (
        <Dialog open onOpenChange={() => show(undefined)}>
          <DialogContent>
            <DialogTitle>{preview.name}</DialogTitle>
            <DialogDescription>{preview.analysis?.description || preview.status}</DialogDescription>
            {preview.url &&
              (preview.mimeType.startsWith("video") ? (
                <video controls src={preview.url} />
              ) : (
                <img src={preview.url} alt={preview.name} className="max-h-[65vh] object-contain" />
              ))}
          </DialogContent>
        </Dialog>
      )}
      {connected && userId && (
        <PartnerLibrary
          userId={userId}
          close={() => open(false)}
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
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-5xl">
        <DialogTitle className="sr-only">Choose media</DialogTitle>
        <DialogDescription className="sr-only">Select files in order</DialogDescription>
        <Library picker={props} />
      </DialogContent>
    </Dialog>
  );
}
