import { useCallback, createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";

import { useQueryClient } from "@tanstack/react-query";
import { LoaderCircle, RotateCw, X } from "lucide-react";

import { MediaContext } from "@/components/partner-context";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

import { useMediaRequest, saveToMedia, UNSUPPORTED_FILE, type Item } from "./client";

export type UploadTask = {
  key: ReturnType<typeof crypto.randomUUID>;
  file: File;
  src: string;
  albumId?: string;
  sectionId?: string;
  assetId?: string;
  error?: string;
  /** Waiting for the first-upload AI choice; nothing is transferring yet. */
  held?: boolean;
};

// Own transfers at the signed-in layout boundary, so navigating to the
// composer never silently discards queued files. Switching accounts clears it.
const UploadContext = createContext<ReturnType<typeof useQueue> | null>(null);
export function MediaUploads({ userId, children }: { userId: string; children: ReactNode }) {
  const client = useQueryClient();
  const { copy } = useUiCopy();
  const queue = useQueue(() => client.invalidateQueries({ queryKey: ["media-library", userId] }));
  return (
    <UploadContext.Provider value={queue}>
      {children}
      {queue.remaining > 0 && (
        <div className="pointer-events-none fixed right-4 bottom-24 z-40 w-56 rounded-xl border bg-card p-3 text-xs shadow-xl lg:right-auto lg:bottom-5 lg:left-5 lg:w-48 xl:left-8 xl:w-52">
          <div className="mb-2 flex justify-between">
            <span>{copy("Uploading")}</span>
            <span className="font-mono tabular-nums">
              {copy("{{remaining, number}} of {{total, number}} left", {
                remaining: queue.remaining,
                total: queue.total,
              })}
            </span>
          </div>
          <div
            role="progressbar"
            aria-label={copy("Media uploads")}
            aria-valuenow={queue.total - queue.remaining}
            aria-valuemin={0}
            aria-valuemax={queue.total}
            className="h-1 overflow-hidden rounded-full bg-muted">
            <div
              className={
                queue.total === queue.remaining
                  ? "h-full bg-primary/40 motion-safe:animate-pulse"
                  : "h-full bg-primary transition-[width]"
              }
              style={{
                width:
                  queue.total === queue.remaining ? "25%" : (100 * (queue.total - queue.remaining)) / queue.total + "%",
              }}
            />
          </div>
        </div>
      )}
      {queue.dialog}
    </UploadContext.Provider>
  );
}

function useQueue(refresh: () => void) {
  const { copy } = useUiCopy();
  const mediaRequest = useMediaRequest();
  const scope = useContext(MediaContext)?.workspaceId;
  const [tasks, setTasks] = useState<UploadTask[]>([]);
  const [ask, setAsk] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const urls = useRef(new Set<string>());
  const queue = useRef<UploadTask[]>([]);
  const [total, setTotal] = useState(0);
  const workers = useRef(0);
  const waiting = useRef<UploadTask[]>([]);
  const active = tasks.some((t) => !t.error && !t.assetId);
  useEffect(() => {
    const owned = urls.current;
    const pending = queue.current;
    return () => {
      pending.length = 0;
      for (const url of owned) URL.revokeObjectURL(url);
      owned.clear();
    };
  }, []);
  useEffect(() => {
    if (!active) return;
    function warn(e: BeforeUnloadEvent) {
      e.preventDefault();
      e.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [active]);
  const discard = useCallback((remove: UploadTask[]) => {
    for (const t of remove) {
      URL.revokeObjectURL(t.src);
      urls.current.delete(t.src);
    }
    setTasks((old) => old.filter((t) => !remove.includes(t)));
  }, []);
  // Once uploads finish, release previews even if the user moved to a
  // different page or the item is beyond the loaded page of a large library.
  useEffect(() => {
    if (active) return;
    const complete = tasks.filter((t) => t.assetId);
    if (complete.length === 0) return;
    const timeout = window.setTimeout(() => discard(complete), 60_000);
    return () => window.clearTimeout(timeout);
  }, [active, tasks, discard]);

  function enqueue(batch: UploadTask[]) {
    const continuing = workers.current > 0;
    setTotal((old) => (continuing ? old : 0) + batch.length);
    queue.current.push(...batch);
    async function run() {
      workers.current++;
      try {
        while (queue.current.length > 0) {
          const task = queue.current.shift()!;
          const update = (patch: Partial<UploadTask>) =>
            setTasks((old) => old.map((t) => (t.key === task.key ? { ...t, ...patch } : t)));
          try {
            const result = await saveToMedia(task.file, task.albumId, task.sectionId, task.key, undefined, scope);
            update({ assetId: result.assetId });
          } catch (error_) {
            update({ error: (error_ as Error).message });
          }
        }
      } finally {
        workers.current--;
        if (!workers.current) refresh();
      }
    }
    while (workers.current < 3 && queue.current.length > 0) void run();
  }
  function add(files: File[], consent: boolean | null, albumId?: string, sectionId?: string) {
    if (files.length === 0) return;
    const batch = files.map((file) => {
      const src = URL.createObjectURL(file);
      urls.current.add(src);
      return { key: crypto.randomUUID(), file, src, albumId, sectionId, held: consent === null };
    });
    setTasks((old) => [...batch, ...old]);
    if (consent === null) {
      waiting.current.push(...batch);
      setError("");
      setAsk(true);
    } else enqueue(batch);
  }
  async function decide(enabled: boolean) {
    setSaving(true);
    try {
      await mediaRequest({ action: "consent", enabled, firstUpload: true });
      setAsk(false);
      const batch = waiting.current.splice(0);
      setTasks((old) => old.map((t) => (t.held ? { ...t, held: false } : t)));
      enqueue(batch.map((t) => ({ ...t, held: false })));
      refresh();
    } catch (error_) {
      setError(copy((error_ as Error).message));
    } finally {
      setSaving(false);
    }
  }
  function retry(task: UploadTask) {
    setTasks((old) => old.map((t) => (t === task ? { ...t, error: undefined } : t)));
    enqueue([task]);
  }
  function cancel() {
    discard(waiting.current.splice(0));
    setAsk(false);
  }
  // Closing by accident would drop the chosen files, so only the buttons answer.
  const dialog = ask && (
    <Dialog open>
      <DialogContent
        className="sm:max-w-xl"
        showCloseButton={false}
        onEscapeKeyDown={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}>
        <DialogTitle>{copy("Let AI help organize your uploads?")}</DialogTitle>
        <DialogDescription>
          {copy(
            "AI providers can analyze photos and sampled video frames to write descriptions and suggest sections. You review the arrangement before it changes. This choice also applies to future uploads. Change it in Media settings.",
          )}
        </DialogDescription>
        {error && <p role="alert">{error}</p>}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="ghost" className="sm:me-auto" disabled={saving} onClick={cancel}>
            {copy("Cancel upload")}
          </Button>
          <Button variant="outline" disabled={saving} onClick={() => decide(false)}>
            {copy("Upload without AI")}
          </Button>
          <Button disabled={saving} onClick={() => decide(true)}>
            {copy("Enable AI and upload")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
  const remaining = tasks.filter((t) => !t.error && !t.assetId).length - waiting.current.length;
  return { total, remaining, tasks, add, dialog, retry, discard, dismiss: (t: UploadTask) => discard([t]) };
}

export function useUploads(items: Item[]) {
  const queue = useContext(UploadContext);
  if (!queue) throw new Error("Missing Media upload provider");
  const { tasks, discard } = queue;
  // Keep local thumbnails until Photo returns a usable rendition.
  useEffect(() => {
    if (tasks.length === 0) return;
    const complete = new Set(items.filter((i) => i.status !== "processing").map((i) => i.id));
    const finished = tasks.filter((t) => t.assetId && complete.has(t.assetId));
    if (finished.length > 0) discard(finished);
  }, [items, tasks, discard]);
  return queue;
}

export function UploadTile({
  task,
  retry,
  dismiss,
}: {
  task: UploadTask;
  retry: (t: UploadTask) => void;
  dismiss: (t: UploadTask) => void;
}) {
  const { copy } = useUiCopy();
  const [ratio, setRatio] = useState(1.33);
  const [failed, setFailed] = useState(false);
  return (
    <div style={tileStyle(ratio)} className="relative min-w-0 overflow-hidden bg-muted">
      {failed ? (
        // The error below already names the file.
        !task.error && <span className="absolute inset-2 truncate">{task.file.name}</span>
      ) : task.file.type.startsWith("video") ? (
        <video
          className="size-full object-contain"
          muted
          playsInline
          preload="metadata"
          src={task.src}
          onLoadedMetadata={({ currentTarget: v }) => setRatio(v.videoWidth / v.videoHeight || 1)}
          onError={() => setFailed(true)}
        />
      ) : (
        <img
          src={task.src}
          className="size-full object-contain"
          alt={task.file.name}
          onLoad={({ currentTarget: i }) => setRatio(i.naturalWidth / i.naturalHeight)}
          onError={() => setFailed(true)}
        />
      )}
      {task.error ? (
        <div className="absolute inset-0 overflow-auto bg-black/80 p-2 text-xs text-white" role="alert">
          <p className="break-words">
            {task.file.name} · {copy(task.error)}
          </p>
          {/* The same file would only be rejected again. */}
          {task.error !== UNSUPPORTED_FILE && (
            <button
              type="button"
              className="p-2"
              onClick={() => retry(task)}
              aria-label={copy("Retry {{name}}", { name: task.file.name })}>
              <RotateCw className="size-4" />
            </button>
          )}
          <button
            type="button"
            className="p-2"
            onClick={() => dismiss(task)}
            aria-label={copy("Dismiss {{name}}", { name: task.file.name })}>
            <X className="size-4" />
          </button>
        </div>
      ) : task.held ? (
        <span className="absolute bottom-1 left-1 rounded bg-black/70 p-1 text-xs text-white">
          {copy("Waiting for your choice")}
        </span>
      ) : (
        <span className="absolute bottom-1 left-1 flex items-center gap-1 rounded bg-black/70 p-1 text-xs text-white">
          <LoaderCircle className="size-3 motion-safe:animate-spin" />
          {task.assetId ? copy("Processing") : copy("Uploading")}
        </span>
      )}
    </div>
  );
}

// Simple Photo Modern uses the same ratio for the row basis and for sharing
// leftover width. A flexible spacer keeps the last row at its natural size.
export function tileStyle(ratio: number) {
  return { aspectRatio: ratio, flexBasis: "calc(var(--row-height) * " + ratio + ")", flexGrow: ratio * 100 };
}
