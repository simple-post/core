import { useEffect, useState } from "react";

import { LoaderCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import type { Source } from "@/lib/media-series/plan";

import { api } from "./series-parts";

import type { Item } from "./client";

type Page = { items: Item[]; total: number };
export function PickPhotos({
  source,
  initial,
  limit,
  close,
  save,
}: {
  source: Source;
  initial: Item[];
  limit: number;
  close: () => void;
  save: (items: Item[]) => void;
}) {
  const [picked, select] = useState(initial);
  const [offset, page] = useState(0);
  const [data, show] = useState<Page>();
  const [error, fail] = useState("");
  useEffect(() => {
    let live = true;
    show(undefined);
    fail("");
    api<Page>("preview", { source, limit: 1, browse: offset })
      .then((data) => {
        if (live) show(data);
      })
      .catch((error_) => {
        if (live) fail(error_.message);
      });
    return () => {
      live = false;
    };
  }, [offset, source]);
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}>
      <DialogContent aria-describedby={undefined} className="flex h-[min(90dvh,820px)] flex-col p-0 sm:max-w-4xl">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b py-3 pl-5 pr-12">
          <DialogTitle>Pick photos in order</DialogTitle>
          <Button variant="ghost" size="sm" onClick={() => select([])}>
            Clear selection
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4">
          {error ? (
            <p role="alert">{error}</p>
          ) : data ? (
            data.total === 0 ? (
              <p>No matching unused photos. Try another filter.</p>
            ) : (
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
                {data.items.map((item) => {
                  const index = picked.findIndex((i) => i.id === item.id);
                  return (
                    <button
                      type="button"
                      aria-pressed={index !== -1}
                      className="relative aspect-square cursor-pointer overflow-hidden rounded-lg disabled:opacity-40 aria-pressed:ring-2 aria-pressed:ring-primary"
                      key={item.id}
                      disabled={picked.length >= limit && index === -1}
                      onClick={() => select(index === -1 ? [...picked, item] : picked.filter((i) => i.id !== item.id))}>
                      <img
                        src={item.thumbnailUrl || item.url || undefined}
                        alt={item.name}
                        className="size-full object-cover"
                      />
                      {index !== -1 && (
                        <span className="absolute top-2 left-2 grid size-6 place-items-center rounded-full bg-primary font-mono text-xs font-medium text-primary-foreground">
                          {index + 1}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )
          ) : (
            <LoaderCircle className="mx-auto mt-10 animate-spin" />
          )}
        </div>
        <footer className="flex flex-wrap items-center gap-2 border-t p-4 text-sm">
          {picked.length} of {limit} selected
          {data && data.total > 40 && (
            <>
              <Button size="sm" variant="outline" disabled={!offset} onClick={() => page(offset - 40)}>
                Previous
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={offset + 40 >= data.total}
                onClick={() => page(offset + 40)}>
                Next
              </Button>
            </>
          )}
          <Button className="ml-auto" disabled={picked.length === 0} onClick={() => save(picked)}>
            Use selected photos
          </Button>
        </footer>
      </DialogContent>
    </Dialog>
  );
}
