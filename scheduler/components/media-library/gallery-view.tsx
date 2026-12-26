import { useRef, useState, type DragEvent, type PointerEvent } from "react";

import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  Expand,
  Pencil,
  Play,
  Trash2,
  Upload,
  X,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogClose } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { cn } from "@/lib/utils";

import { AnalysisBadge } from "./analysis";
import { keepDialogFocus } from "./controls";
import { Description } from "./description";
import { History, UsageBadge } from "./discovery";
import { insertionAnchor, statusLabel, type gallerySections } from "./gallery";
import { Thumbnail } from "./thumbnail";
import { tileStyle, UploadTile, type UploadTask, type useUploads } from "./uploads";

import type { Item } from "./client";
import type { Mark } from "./day-planner";

export function Lightbox({ items, id, show }: { items: Item[]; id: string; show: (id: string) => void }) {
  const index = items.findIndex((i) => i.id === id);
  const item = items[index];
  const start = useRef(0);
  const { copy } = useUiCopy();
  if (!item) return null;
  function step(by: number) {
    show(items[(index + by + items.length) % items.length].id);
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) show("");
      }}>
      <DialogContent
        showCloseButton={false}
        overlayClassName="bg-black/95"
        className="h-dvh max-w-none grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)_auto] gap-1 rounded-none border-none bg-transparent p-2 text-white sm:max-w-none"
        onKeyDown={(e) => {
          if (e.target instanceof HTMLVideoElement) return;
          if (e.key === "ArrowLeft") step(-1);
          if (e.key === "ArrowRight") step(1);
        }}>
        <header className="flex min-w-0 items-center gap-3 px-2">
          <DialogTitle className="min-w-0 flex-1 truncate text-sm font-medium">{item.name}</DialogTitle>
          <span className="font-mono text-xs">
            {index + 1} / {items.length}
          </span>
          <History key={item.id} item={item} />
          <DialogClose aria-label={copy("Close preview")} className="rounded-full p-2 hover:bg-white/15">
            <X />
          </DialogClose>
        </header>
        <div
          className="relative flex min-h-0 items-center justify-center"
          onTouchStart={(e) => {
            start.current = e.touches[0].clientX;
          }}
          onTouchEnd={(e) => {
            const delta = e.changedTouches[0].clientX - start.current;
            if (Math.abs(delta) > 60 && !(e.target instanceof HTMLVideoElement)) step(delta < 0 ? 1 : -1);
          }}>
          {item.mimeType?.startsWith("video") && item.url ? (
            <video
              className="size-full object-contain"
              controls
              src={item.url}
              poster={item.thumbnailUrl ?? undefined}
            />
          ) : item.url || item.thumbnailUrl ? (
            <img
              key={item.id}
              alt={item.description || item.name}
              src={item.url ?? item.thumbnailUrl ?? undefined}
              className="size-full object-contain"
              onError={(e) => {
                if (item.thumbnailUrl && e.currentTarget.src !== item.thumbnailUrl)
                  e.currentTarget.src = item.thumbnailUrl;
              }}
            />
          ) : (
            statusLabel(item.status, copy)
          )}
          {items.length > 1 &&
            [-1, 1].map((n) => (
              <button
                type="button"
                className={cn(
                  "absolute top-1/2 -translate-y-1/2 rounded-full bg-black/50 p-2 hover:bg-black/80",
                  n < 0 ? "left-1" : "right-1",
                )}
                key={n}
                aria-label={n < 0 ? copy("Previous file") : copy("Next file")}
                onClick={() => step(n)}>
                {n < 0 ? <ChevronLeft /> : <ChevronRight />}
              </button>
            ))}
        </div>
        <footer className="mx-auto flex min-w-0 max-w-3xl flex-col items-center gap-2 px-4 py-2 sm:flex-row sm:gap-4">
          <DialogDescription className="max-h-[13dvh] min-w-0 overflow-auto text-center text-sm break-words text-white/80 sm:text-left">
            {item.description ||
              item.analysis?.description ||
              (item.pending
                ? copy("Analyzing…")
                : item.width && item.height
                  ? item.width + " × " + item.height
                  : statusLabel(item.status, copy))}
          </DialogDescription>
          {item.mimeType?.startsWith("image/") && item.status === "ready" && <Description key={item.id} item={item} />}
        </footer>
      </DialogContent>
    </Dialog>
  );
}

type Section = ReturnType<typeof gallerySections>[number];
type Props = {
  marks?: Map<string, Mark>;
  editing?: boolean;
  waitingSections?: Set<string>;
  loadFailed?: boolean;
  controls?: (id: string) => React.ReactNode;
  sections: Section[];
  selected: string[];
  select: (id: string, shift: boolean) => void;
  replace: (ids: string[]) => void;
  show: (id: string) => void;
  picker: boolean;
  positioned: boolean;
  uploads: ReturnType<typeof useUploads>;
  pending: UploadTask[];
  onUpload: (files: File[], sectionId?: string) => void;
  onChoose: (sectionId: string) => void;
  onMove: (ids: string[], sectionId: string, beforeAssetId?: string) => void;
  onSection: (action: string, section: Section, index: number) => void;
};

function SectionMenu({ section, index, props }: { section: Section; index: number; props: Props }) {
  const action = (name: string) => props.onSection(name, section, index);
  const { copy } = useUiCopy();
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-8 text-muted-foreground"
          aria-label={copy("Section options for {{section}}", { section: section.title || copy("Main") })}>
          <Ellipsis />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent onCloseAutoFocus={keepDialogFocus} align="start">
        <DropdownMenuItem onSelect={() => props.onChoose(section.id)}>
          <Upload />
          {copy("Upload to section")}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => action("renameSection")}>
          <Pencil />
          {copy("Rename section")}
        </DropdownMenuItem>
        {props.sections.length > 1 && (
          <>
            <DropdownMenuItem disabled={index === 0} onSelect={() => action("up")}>
              <ArrowUp />
              {copy("Move up")}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={index === props.sections.length - 1} onSelect={() => action("down")}>
              <ArrowDown />
              {copy("Move down")}
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onSelect={() => action("deleteSection")}>
              <Trash2 />
              {copy("Remove section")}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

type Point = { x: number; y: number };
function bounds(a: Point, b: Point) {
  return { left: Math.min(a.x, b.x), top: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

export function GalleryView(props: Props) {
  const { picker, sections, selected, pending, uploads } = props;
  const { copy } = useUiCopy();
  const [drop, setDrop] = useState<{ section: string; index?: number }>();
  const moving = useRef<string[]>([]);
  const origin = useRef<Point | undefined>(undefined);
  const [box, setBox] = useState<ReturnType<typeof bounds>>();
  const initialSelection = useRef<string[]>([]);
  const preventClick = useRef(false);
  function start(e: PointerEvent<HTMLDivElement>) {
    if (props.marks) return;
    preventClick.current = false;
    if (e.pointerType !== "mouse" || e.button !== 0 || !(e.target instanceof Element)) return;
    const tile = e.target.closest<HTMLElement>("[data-asset]");
    if (e.target.closest("button") && !tile) return;
    if (tile?.draggable && !e.shiftKey) return;
    initialSelection.current = selected;
    origin.current = { x: e.clientX, y: e.clientY };
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    if (!origin.current || !(e.buttons & 1)) return;
    const rect = bounds(origin.current, { x: e.clientX, y: e.clientY });
    if (!preventClick.current && rect.width + rect.height < 6) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    preventClick.current = true;
    setBox(rect);
    const ids: string[] = [];
    for (const node of e.currentTarget.querySelectorAll<HTMLButtonElement>("[data-asset]")) {
      const b = node.getBoundingClientRect();
      if (
        !node.disabled &&
        b.right > rect.left &&
        b.bottom > rect.top &&
        b.left < rect.left + rect.width &&
        b.top < rect.top + rect.height
      )
        ids.push(node.dataset.asset!);
    }
    props.replace(e.ctrlKey || e.metaKey ? [...new Set([...initialSelection.current, ...ids])] : ids);
  }
  function end() {
    origin.current = undefined;
    setBox(undefined);
  }
  function position(e: DragEvent, section: Section) {
    if (!props.positioned || moving.current.length === 0 || !(e.target instanceof Element)) return;
    const tile = e.target.closest<HTMLElement>("[data-index]");
    if (!tile) return;
    const rect = tile.getBoundingClientRect();
    const index = Number(tile.dataset.index);
    if (index >= section.files.length) return;
    return { index: index + Number(e.clientX > rect.left + rect.width / 2), hovered: section.files[index].id };
  }
  function finish() {
    moving.current = [];
    setDrop(undefined);
  }
  const tasks = new Set(pending.map((t) => t.assetId));
  return (
    <div
      className="select-none"
      role="group"
      aria-label={copy("Gallery")}
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onClickCapture={(e) => {
        if (preventClick.current && e.detail) {
          e.stopPropagation();
          preventClick.current = false;
        }
      }}
      onDragEnd={finish}>
      {box && <div className="pointer-events-none fixed z-40 border border-primary bg-primary/15" style={box} />}
      {sections.map((s, si) => {
        const files = s.files;
        const local = pending.filter((t) => !s.id || (t.sectionId ?? sections[0].id) === s.id);
        const over = drop?.section === s.id;
        return (
          <section
            key={s.id || s.title}
            aria-label={s.title || copy("Media files")}
            className={cn(
              "relative min-h-20",
              si > 0 && "mt-8",
              over && drop.index === undefined && "rounded-md outline-2 outline-primary",
            )}
            onDragOver={(e) => {
              if (picker || (moving.current.length === 0 && !e.dataTransfer.types.includes("Files"))) return;
              e.preventDefault();
              const index = position(e, s)?.index;
              if (!over || drop.index !== index) setDrop({ section: s.id, index });
            }}
            onDragLeave={(e) => {
              if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setDrop(undefined);
            }}
            onDrop={(e) => {
              e.preventDefault();
              e.stopPropagation();
              if (!picker) {
                if (e.dataTransfer.files.length > 0) props.onUpload([...e.dataTransfer.files], s.id || undefined);
                else if (moving.current.length > 0 && s.id) {
                  const target = position(e, s);
                  if (!target || !moving.current.includes(target.hovered)) {
                    props.onMove(
                      moving.current,
                      s.id,
                      target ? insertionAnchor(files, target.index, moving.current) : undefined,
                    );
                  }
                }
              }
              finish();
            }}>
            {(s.title || (s.id && sections.length > 1)) && (
              <div className="mb-2 flex items-center gap-2">
                <h2 className="truncate text-base font-semibold tracking-tight">{s.title || copy("Main")}</h2>
                {s.id && !picker && <SectionMenu section={s} index={si} props={props} />}
              </div>
            )}
            {props.controls?.(s.id)}
            <div className="flex flex-wrap gap-1 [--row-height:6rem] sm:[--row-height:8rem] md:[--row-height:9rem] lg:[--row-height:10rem] 2xl:[--row-height:12rem]">
              {local.map((t) => (
                <UploadTile key={t.key} task={t} retry={uploads.retry} dismiss={uploads.dismiss} />
              ))}
              {files.map((item, index) => {
                if (tasks.has(item.id)) return null;
                const number = selected.indexOf(item.id) + 1;
                const ratio = item.width && item.height ? item.width / item.height : 4 / 3;
                const mark = props.marks?.get(item.id);
                const disabled =
                  !!props.editing ||
                  (!!props.marks && !["image/jpeg", "image/png", "image/webp"].includes(item.mimeType)) ||
                  item.status === "processing" ||
                  (picker && item.status !== "ready");
                return (
                  <div
                    key={item.id}
                    data-index={index}
                    style={tileStyle(ratio)}
                    className={cn(
                      "group relative min-w-0 bg-muted",
                      over &&
                        drop.index === index &&
                        "before:absolute before:inset-y-0 before:-left-1 before:w-1 before:bg-primary",
                      over &&
                        index === files.length - 1 &&
                        drop.index === files.length &&
                        "after:absolute after:inset-y-0 after:-right-1 after:w-1 after:bg-primary",
                    )}>
                    <button
                      type="button"
                      disabled={disabled}
                      data-asset={item.id}
                      aria-label={
                        mark
                          ? copy("{{name}}, Day {{day, number}}, photo {{position, number}}", {
                              name: item.name,
                              day: mark.day + 1,
                              position: mark.position,
                            })
                          : item.name
                      }
                      aria-pressed={!!number || !!mark}
                      draggable={!picker && !!s.id && !disabled}
                      onDragStart={(e) => {
                        if (e.shiftKey) {
                          e.preventDefault();
                          return;
                        }
                        end();
                        moving.current = number ? selected : [item.id];
                        e.dataTransfer.setData("application/x-simplepost-item", item.id);
                        e.dataTransfer.effectAllowed = "move";
                      }}
                      onClick={(e) => props.select(item.id, e.shiftKey)}
                      className="absolute inset-0 size-full cursor-pointer overflow-hidden outline-offset-2 focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-primary">
                      {item.thumbnailUrl ? (
                        <Thumbnail key={item.id} item={item} />
                      ) : (
                        <span className="text-xs">{statusLabel(item.status, copy)}</span>
                      )}
                      <span
                        className={cn(
                          "absolute inset-0",
                          number ? "ring-3 ring-primary ring-inset" : "group-hover:bg-black/10",
                        )}
                      />
                      <span className="absolute bottom-2 left-2 flex flex-col items-start gap-1">
                        {item.mimeType?.startsWith("video") && (
                          <Play className="size-6 rounded-full bg-black/60 p-1 text-white" />
                        )}
                        {!number && item.analysisState && <AnalysisBadge state={item.analysisState} />}
                      </span>
                      {item.usage && <UsageBadge usage={item.usage} />}
                      {mark && (
                        <span
                          className="absolute inset-0 rounded-sm"
                          style={{ boxShadow: "inset 0 0 0 4px " + mark.color }}>
                          <span
                            className="absolute top-1 left-1 whitespace-nowrap rounded-full px-1.5 py-0.5 text-[10px] sm:top-2 sm:left-2 sm:text-[11px] font-semibold text-black"
                            style={{ background: mark.color }}>
                            {copy("Day {{day, number}} · {{position, number}}", {
                              day: mark.day + 1,
                              position: mark.position,
                            })}
                          </span>
                        </span>
                      )}
                      {number > 0 && (
                        <span className="absolute top-2 left-2 flex size-6 items-center justify-center rounded-full bg-primary font-mono text-xs font-semibold text-primary-foreground">
                          {number}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      aria-label={copy("Preview {{name}}", { name: item.name })}
                      onClick={() => props.show(item.id)}
                      className="absolute top-1 right-1 rounded-full bg-black/60 p-2 text-white hover:bg-black focus-visible:opacity-100 pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 pointer-fine:group-focus-within:opacity-100">
                      <Expand className="size-4" />
                    </button>
                  </div>
                );
              })}
              {(local.length > 0 || files.length > 0) && <div aria-hidden className="grow-[1000000] basis-0" />}
            </div>
            {!props.controls &&
              files.length === 0 &&
              local.length === 0 &&
              (props.waitingSections?.has(s.id) ? (
                <div className="flex min-h-24 items-center justify-center rounded-lg bg-muted/40 text-muted-foreground">
                  {props.loadFailed ? copy("Some photos could not load.") : copy("Loading photos…")}
                </div>
              ) : (
                <div className="flex min-h-36 items-center justify-center rounded-lg border border-dashed text-muted-foreground">
                  {picker ? (
                    copy("No files here yet.")
                  ) : (
                    <Button type="button" variant="ghost" onClick={() => props.onChoose(s.id)}>
                      <Upload />
                      {copy("Drop photos or videos here, or browse")}
                    </Button>
                  )}
                </div>
              ))}
          </section>
        );
      })}
    </div>
  );
}
