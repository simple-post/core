import { useEffect, useMemo, useState } from "react";

import { SimplePostVideoEditor } from "@/components/browser-video-editor";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { depthPreview } from "@/components/video-depth-preview";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { Batch } from "@/lib/media-series/plan";
import { cutFor, saveCut } from "@/lib/media-series/video";

import type { Item } from "./client";
import type { VideoProject } from "@simple-post/video-core";

export default function SeriesVideo({
  rows,
  index,
  items,
  close,
  save,
}: {
  rows: Batch[];
  index: number;
  items: Item[];
  close: () => void;
  save: (rows: Batch[], all: boolean) => Promise<void>;
}) {
  const row = rows[index];
  const { copy } = useUiCopy();
  const [cut, edit] = useState<VideoProject>(() => cutFor(row));
  const [error, fail] = useState("");
  const count = rows.filter((r) => r.format === "video").length;
  const [saving, setSaving] = useState(false);
  const [all, setAll] = useState(count > 1 && !row.cut);
  const assets = useMemo(
    () =>
      Object.fromEntries(
        row.assetIds.map((id, i) => {
          const item = items.find((item) => item.id === id)!;
          const key = "photo-" + (i + 1);
          return [
            key,
            {
              id: key,
              name: item.name,
              url: item.url || item.thumbnailUrl || "",
              thumbnailUrl: item.thumbnailUrl ?? undefined,
            },
          ];
        }),
      ),
    [items, row],
  );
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
      fail((error_ as Error).message);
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
        className="flex h-[min(96dvh,1000px)] max-w-[98vw] flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(97vw,1560px)]">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-3 pr-12">
          <div className="mr-auto">
            <DialogTitle className="text-base">Video for post {index + 1}</DialogTitle>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {all
                ? "Each video keeps its own photos. Timing, framing, motion and text are shared."
                : "Only this post’s video will change."}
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
              Apply to all {count} videos
            </label>
          )}
          <Button size="sm" disabled={saving} onClick={apply}>
            {saving ? "Saving…" : all ? "Save all videos" : "Save video"}
          </Button>
        </div>
        {error && (
          <p role="alert" className="px-4 py-2 text-sm text-destructive">
            {error}
          </p>
        )}
        <div inert={saving} className="post-video-composer-editor flex min-h-0 flex-1 flex-col overflow-y-auto">
          <SimplePostVideoEditor
            showExport={false}
            renderMode="browser"
            value={cut}
            assets={assets}
            host={host}
            onChange={edit}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
