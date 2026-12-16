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
  save: (rows: Batch[], all: boolean) => void;
}) {
  const row = rows[index];
  const { copy } = useUiCopy();
  const [cut, edit] = useState<VideoProject>(() => cutFor(row));
  const [error, fail] = useState("");
  const count = rows.filter((r) => r.format === "video").length;
  const applyAll = count > 1 && !row.cut;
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
    () => ({ prepareDepth: depthPreview((id) => assets[id].url, depth, copy) }),
    [assets, depth, copy],
  );
  function apply(all: boolean) {
    try {
      save(saveCut(rows, index, cut, all), all);
    } catch (error_) {
      fail((error_ as Error).message);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}>
      <DialogContent
        aria-describedby={undefined}
        className="flex h-[min(96dvh,1000px)] max-w-[98vw] flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(97vw,1560px)]">
        <div className="flex flex-wrap items-center gap-2 border-b py-2 pl-4 pr-11">
          <DialogTitle className="mr-auto text-sm">Simple Video · Post {index + 1}</DialogTitle>
          <Button size="sm" variant={applyAll ? "outline" : "default"} onClick={() => apply(false)}>
            Save this post
          </Button>
          {count > 1 && (
            <Button size="sm" variant={applyAll ? "default" : "outline"} onClick={() => apply(true)}>
              Apply to all
            </Button>
          )}
        </div>
        {count > 1 && (
          <p className="border-b px-4 py-2 text-xs text-muted-foreground">
            Apply to all saves the framing, timing, motion and on-screen text for all {count} videos. Each keeps its own
            photos.
          </p>
        )}
        {error && (
          <p role="alert" className="px-4 py-2 text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="post-video-composer-editor flex min-h-0 flex-1 flex-col overflow-y-auto">
          <SimplePostVideoEditor renderMode="browser" value={cut} assets={assets} host={host} onChange={edit} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
