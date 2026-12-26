import { useContext, useEffect, useMemo, useState } from "react";

import { embeddedEditor, focusEditor, SimplePostVideoEditor } from "@/components/browser-video-editor";
import { MediaContext } from "@/components/partner-context";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { depthPreview } from "@/components/video-depth-preview";
import { sourceCopy } from "@/lib/i18n/source-copy";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { Batch } from "@/lib/media-series/plan";
import { cutFor, saveCut } from "@/lib/media-series/video";
import { cn } from "@/lib/utils";

import { VideoProgress } from "./video-progress";

import type { Item } from "./client";
import type { VideoProject } from "@simple-post/video-core";
import type { EditorAsset } from "@simple-post/video-editor";

type Props = {
  rows: Batch[];
  index: number;
  items: Pick<Item, "id" | "name">[];
  close: () => void;
  save: (rows: Batch[], all: boolean) => Promise<void>;
  /** Fills a mobile app's web view, which has no media context. */
  embedded?: boolean;
  workspaceId?: string | null;
};

export default function SeriesVideo(props: Props) {
  const ctx = useContext(MediaContext);
  const workspaceId = props.workspaceId ?? ctx?.workspaceId ?? null;
  const key = JSON.stringify([ctx?.userId, workspaceId, props.index, props.rows[props.index].assetIds]);
  return <Editor key={key} {...props} workspaceId={workspaceId} />;
}

function Editor({ rows, index, items, close, save, embedded, workspaceId }: Props & { workspaceId: string | null }) {
  const row = rows[index];
  const { copy } = useUiCopy();
  const [cut, edit] = useState<VideoProject>(() => cutFor(row));
  const [error, fail] = useState("");
  const count = rows.filter((r) => r.format === "video").length;
  const [saving, setSaving] = useState(false);
  const [all, setAll] = useState(count > 1 && !row.cut);
  // The dialog is keyed by scope and ordered asset IDs. Gallery refetches (and
  // signed URL changes) must not restart an edit or invalidate its textures.
  const [photos] = useState(() =>
    row.assetIds.map((assetId, i) => ({
      assetId,
      id: "photo-" + (i + 1),
      name: items.find((item) => item.id === assetId)?.name || copy("Photo {{number, number}}", { number: i + 1 }),
    })),
  );
  const [assets, setAssets] = useState<Record<string, EditorAsset>>({});
  const [attempt, retry] = useState(0);
  const [done, setDone] = useState(0);
  const [problem, setProblem] = useState("");
  const ready = done === photos.length;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const sources: Record<string, EditorAsset> = {};
    let next = 0,
      loaded = 0;
    async function worker() {
      while (!signal.aborted && next < photos.length) {
        const { id, assetId, name } = photos[next++];
        const response = await fetch("/api/media/series", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "previewPhoto", workspaceId, assetId }),
          signal,
        });
        if (!response.ok || response.headers.get("content-type") !== "image/jpeg") {
          const info = await response.json().catch(() => null);
          throw new Error(info?.error || sourceCopy("Could not load a photo for this video."));
        }
        const blob = await response.blob();
        signal.throwIfAborted();
        sources[id] = { id, name, url: URL.createObjectURL(blob) };
        if (++loaded === photos.length) setAssets(sources);
        setDone(loaded);
      }
    }
    const dispose = () => {
      controller.abort();
      for (const source of Object.values(sources)) URL.revokeObjectURL(source.url);
    };
    void Promise.all(Array.from({ length: Math.min(3, photos.length) }, worker)).catch((error_: Error) => {
      if (signal.aborted) return;
      controller.abort();
      setProblem(error_.message);
    });
    return dispose;
  }, [photos, workspaceId, attempt]);
  const depth = useMemo(() => new Map<string, string>(), []);
  useEffect(
    () => () => {
      for (const url of depth.values()) URL.revokeObjectURL(url);
      depth.clear();
    },
    [depth],
  );
  const host = useMemo(
    () => ({ supportsLama: true, prepareDepth: depthPreview((id) => assets[id].url, depth, copy) }),
    [assets, depth, copy],
  );
  async function apply() {
    setSaving(true);
    fail("");
    try {
      await save(saveCut(rows, index, cut, all), all);
    } catch (error_) {
      fail(copy((error_ as Error).message));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !saving) close();
      }}>
      <DialogContent
        aria-describedby={undefined}
        onOpenAutoFocus={embedded ? focusEditor : undefined}
        className={cn(
          "flex h-[min(96dvh,1000px)] max-w-[98vw] flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(97vw,1560px)]",
          embedded && embeddedEditor,
        )}>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-3 pr-12">
          <div className="mr-auto">
            <DialogTitle className="text-base">
              {copy("Video for post {{number, number}}", { number: index + 1 })}
            </DialogTitle>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {all
                ? copy("Each video keeps its own photos. Timing, framing, motion and text are shared.")
                : copy("Only this post’s video will change.")}
            </p>
          </div>
          {count > 1 && (
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4 cursor-pointer accent-primary"
                checked={all}
                onChange={(e) => setAll(e.target.checked)}
                disabled={saving}
              />
              {copy("Apply to all {{count, number}} videos", { count })}
            </label>
          )}
          <Button size="sm" disabled={!ready || saving} onClick={apply}>
            {saving ? copy("Saving…") : all ? copy("Save all videos") : copy("Save video")}
          </Button>
        </div>
        {error && (
          <p role="alert" className="px-4 py-2 text-sm text-destructive">
            {error}
          </p>
        )}
        <div inert={saving} className="post-video-composer-editor flex min-h-0 flex-1 flex-col overflow-y-auto">
          {problem ? (
            <div className="m-auto flex flex-col items-center gap-3 p-6">
              <p role="alert" className="text-sm text-destructive">
                {copy(problem)}
              </p>
              <Button
                variant="outline"
                onClick={() => {
                  setProblem("");
                  setDone(0);
                  retry((n) => n + 1);
                }}>
                {copy("Retry preview")}
              </Button>
            </div>
          ) : ready ? (
            <SimplePostVideoEditor
              showExport={false}
              renderMode="browser"
              value={cut}
              assets={assets}
              host={host}
              onChange={edit}
            />
          ) : (
            <div className="m-auto">
              <VideoProgress done={done} total={photos.length} />
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
