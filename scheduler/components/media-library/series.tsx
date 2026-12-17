import { useContext, useState } from "react";

import { useQuery } from "@tanstack/react-query";
import { Layers3, ArrowRight } from "lucide-react";

import { MediaContext } from "@/components/partner-context";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { batchPhotos, type Settings, type Source, type PlanSummary } from "@/lib/media-series/plan";

import { Activity, api, field, Field, soft, Time } from "./series-parts";

import type { Album, Item } from "./client";

export function defaults(): Settings {
  const first = new Date();
  first.setDate(first.getDate() + 1);
  first.setHours(10, 0, 0, 0);
  return {
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    first: first.toISOString(),
    days: 1,
    brief: "",
    accountIds: [],
    action: "draft",
    repeat: false,
    generate: false,
    source: null,
    posts: [],
  };
}
export function Amount({
  label,
  max,
  value,
  change,
}: {
  label: string;
  max: number;
  value: number;
  change: (n: number) => void;
}) {
  return (
    <Field label={label}>
      <select className={field} value={value} onChange={(e) => change(Number(e.target.value))}>
        {Array.from({ length: max }, (_, i) => (
          <option key={i}>{i + 1}</option>
        ))}
      </select>
    </Field>
  );
}
export function Cadence({ settings, change }: { settings: Settings; change: (value: Partial<Settings>) => void }) {
  return (
    <div className="flex flex-wrap gap-3">
      <Field label="First post">
        <Time at={settings.first} zone={settings.zone} change={(first) => change({ first })} />
      </Field>
      <Field label="Frequency">
        <select className={field} value={settings.days} onChange={(e) => change({ days: Number(e.target.value) })}>
          {Array.from({ length: 90 }, (_, i) => (
            <option key={i} value={i + 1}>
              {i === 0 ? "Daily" : i === 6 ? "Weekly" : "Every " + (i + 1) + " days"}
            </option>
          ))}
        </select>
      </Field>
    </div>
  );
}
type Props = {
  activity?: string;
  albums: Album[];
  albumId: string;
  selected: Item[];
  close: () => void;
  open: (id: string) => void;
};
export function Series({ activity, albums, albumId, selected, close, open }: Props) {
  const ctx = useContext(MediaContext);
  const workspaceId = ctx?.workspaceId ?? null;
  const history = activity !== undefined;
  const status = useQuery({
    queryKey: ["media-library", ctx?.userId, ctx?.workspaceId, "series-notice"],
    queryFn: () => api<PlanSummary[]>("status", { workspaceId }),
    enabled: history,
    refetchInterval: history ? 8000 : false,
  });
  const [busy, work] = useState(false),
    [error, fail] = useState("");
  const [settings, set] = useState(defaults);
  const [sourceId, choose] = useState(
    albumId || albums.find((a) => !a.series && a.sections.some((s) => s._count.sectionAssets))?.id || "",
  );
  const source = albums.find((a) => a.id === sourceId);
  const [size, resize] = useState(3),
    [limit, prepare] = useState(3);
  const [order, arrange] = useState<Source["order"]>("ordered");
  const [title, name] = useState("");
  const [key] = useState(() => crypto.randomUUID());
  const manual = selected.length > 0;
  const label = ((!manual && source?.name) || "Selected photos").slice(0, 66) + " series";
  const plans = status.data ?? [];
  const seriesAlbums = albums.filter((a) => a.series).reverse();
  async function run(fn: () => Promise<void>) {
    work(true);
    fail("");
    try {
      await fn();
    } catch (error_) {
      fail((error_ as Error).message);
    } finally {
      work(false);
    }
  }
  const selection = manual ? null : { albumId: sourceId, size, order };
  const preview = useQuery({
    queryKey: ["media-library", ctx?.userId, workspaceId, "series-preview", selection, limit, source?.version],
    enabled: !manual && !history && !!source,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    queryFn: () => api<{ groups: string[][]; items: Item[] }>("preview", { source: selection, limit, workspaceId }),
  });
  const groups = manual
    ? batchPhotos(
        selected.map((item) => item.id),
        size,
      )
    : (preview.data?.groups ?? []);
  const items = manual ? selected : (preview.data?.items ?? []);
  const total = groups.flat().length;
  async function create() {
    if (groups.length === 0)
      throw new Error("No unused photos matched. Select photos directly to reuse them or try another album.");
    if (groups.length > 12)
      throw new Error("Choose fewer photos or increase photos per post. You can prepare up to 12 posts at once.");
    const { galleryId } = await api<{ galleryId: string }>("create", {
      name: title.trim() || label,
      requestKey: key,
      groups,
      settings: { ...settings, source: selection, repeat: false },
      workspaceId,
    });
    open(galleryId);
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !busy) close();
      }}>
      <DialogContent className={"max-h-[92dvh] overflow-y-auto " + (history ? "sm:max-w-3xl" : "sm:max-w-xl")}>
        <DialogTitle className="flex items-center gap-2">
          <Layers3 className="size-5 text-primary" />
          {history ? "Series" : "Create Post Series"}
        </DialogTitle>
        <DialogDescription>
          {history
            ? "Open a series album or check what happened to each post."
            : "Each group becomes one post. You can move photos and edit captions before scheduling."}
        </DialogDescription>
        {history ? (
          <>
            {seriesAlbums.length > 0 && (
              <div className="max-h-44 overflow-y-auto rounded-xl border p-1">
                {seriesAlbums.map((a) => (
                  <button
                    key={a.id}
                    onClick={() => open(a.id)}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-muted">
                    <span className="truncate">{a.name}</span>
                    <span className="ml-auto shrink-0 text-xs text-muted-foreground">{a.sections.length} sections</span>
                    <ArrowRight className="size-4" />
                  </button>
                ))}
              </div>
            )}
            <h3 className="mt-2 text-sm font-medium">History</h3>
            {status.isLoading ? (
              "Loading…"
            ) : status.error ? (
              status.error.message
            ) : (
              <Activity
                series={[...plans].sort((a, b) => Number(b.id === activity) - Number(a.id === activity))}
                busy={busy}
                update={(action, id) =>
                  run(async () => {
                    await api(action, { id, workspaceId });
                    await status.refetch();
                  })
                }
              />
            )}
          </>
        ) : (
          <fieldset disabled={busy} className="grid min-w-0 gap-4">
            <Field label="Series name">
              <input
                className={field}
                maxLength={80}
                placeholder={label}
                value={title}
                onChange={(e) => name(e.target.value)}
              />
            </Field>
            {manual ? (
              <p>{selected.length} selected photos</p>
            ) : (
              <Field label="Source album">
                <select className={field} value={sourceId} onChange={(e) => choose(e.target.value)}>
                  <option value="">Choose album</option>
                  {albums
                    .filter((a) => !a.series)
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                        {a.connected ? " · Simple Photo" : ""}
                      </option>
                    ))}
                </select>
              </Field>
            )}
            <div className="flex flex-wrap gap-3 [&>label]:grow">
              {!manual && (
                <Field label="Unused photos">
                  <select className={field} value={order} onChange={(e) => arrange(e.target.value as Source["order"])}>
                    <option value="ordered">Album order</option>
                    <option value="shuffle">Shuffle</option>
                    <option value="section">Keep sections</option>
                  </select>
                </Field>
              )}
              {order !== "section" && <Amount label="Photos per post" max={10} value={size} change={resize} />}
              {!manual && <Amount label="Posts to prepare" max={12} value={limit} change={prepare} />}
            </div>
            <div aria-live="polite" className="min-w-0">
              {preview.isFetching ? (
                <p className={soft}>Finding unused photos…</p>
              ) : preview.error ? (
                <p role="alert" className="text-sm text-destructive">
                  {preview.error.message}
                </p>
              ) : groups.length > 0 ? (
                <div className="flex gap-4 overflow-x-auto pb-2" aria-label="Post preview">
                  {groups.map((group, i) => (
                    <div key={i} className="shrink-0">
                      <div className="mb-1.5 flex items-center -space-x-3">
                        {group.slice(0, 4).map((id) => {
                          const item = items.find((a) => a.id === id);
                          return (
                            <img
                              key={id}
                              alt={item?.name ?? ""}
                              src={item?.thumbnailUrl || item?.url || undefined}
                              className="size-14 rounded-lg border-2 border-background bg-muted object-cover"
                            />
                          );
                        })}
                        {group.length > 4 && (
                          <span className="grid size-10 place-items-center rounded-lg border-2 border-background bg-muted text-xs">
                            +{group.length - 4}
                          </span>
                        )}
                      </div>
                      <span className={soft}>Post {i + 1}</span>
                    </div>
                  ))}
                </div>
              ) : source ? (
                <p className={soft}>No unused photos here. Select photos in the album to reuse them.</p>
              ) : null}
            </div>
            <Field label="Caption instructions (optional)">
              <textarea
                className={field + " h-auto py-2"}
                rows={2}
                placeholder="Write short captions about our week on the coast"
                value={settings.brief}
                maxLength={400}
                onChange={(e) => set({ ...settings, brief: e.target.value })}
              />
            </Field>
            <Cadence settings={settings} change={(v) => set({ ...settings, ...v })} />
            <div className="flex items-center justify-between gap-3 border-t pt-4">
              <span className={soft}>
                {total} {total === 1 ? "photo" : "photos"} · {groups.length} {groups.length === 1 ? "post" : "posts"}
              </span>
              <Button disabled={groups.length === 0 || preview.isFetching} onClick={() => run(create)}>
                {busy ? "Preparing…" : "Create Post Series"}
                <ArrowRight />
              </Button>
            </div>
          </fieldset>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
