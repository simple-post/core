import { useContext, useState } from "react";

import { useQuery } from "@tanstack/react-query";
import { History, ArrowRight } from "lucide-react";

import { MediaContext } from "@/components/partner-context";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { resize, type SavedDays } from "@/lib/media-series/days";
import { batchPhotos, type Settings, type PlanSummary } from "@/lib/media-series/plan";

import { Activity, api, field, Field, Photo, soft, Time } from "./series-parts";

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
export function currentSeries(s: PlanSummary) {
  return s.status === "active" || !!s.hasDrafts || !!s.inFlight || s.status === "failed" || s.status === "waiting";
}
export function Series({
  activity,
  albums,
  albumId,
  selected,
  close,
  open,
  drafts,
  begin,
}: {
  activity?: string;
  albums: Album[];
  albumId: string;
  selected: Item[];
  close: () => void;
  open: (id: string) => void;
  drafts: SavedDays[];
  begin: (d: SavedDays) => Promise<void>;
}) {
  const ctx = useContext(MediaContext);
  const workspaceId = ctx?.workspaceId ?? null;
  const history = activity !== undefined;
  const status = useQuery({
    queryKey: ["media-library", ctx?.userId, ctx?.workspaceId, "series-notice"],
    queryFn: () => api<PlanSummary[]>("status", { workspaceId }),
    enabled: history,
    refetchInterval: history ? 8000 : false,
  });
  const [past, toggle] = useState(false);
  const [busy, work] = useState(false),
    [error, fail] = useState("");
  const choices = albums.filter(
    (a) => !a.series && selected.every((i) => i.memberships.some((m) => m.albumId === a.id)),
  );
  const [sourceId, choose] = useState(albumId || choices[0]?.id || "");
  const source = choices.find((a) => a.id === sourceId);
  const [size, perDay] = useState(Math.min(10, Math.max(3, Math.ceil(selected.length / 12))));
  const [count, days] = useState(Math.min(12, Math.max(3, Math.ceil(selected.length / size))));
  const [start, set] = useState(defaults);
  const [title, name] = useState("");
  const [key] = useState(() => "days:" + crypto.randomUUID());
  const plans = (status.data ?? []).filter((s) => (past ? !currentSeries(s) : currentSeries(s)));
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
  function create() {
    if (!source) return;
    const groups = batchPhotos(
      selected.map((i) => i.id),
      size,
    );
    return run(async () => {
      const plan = resize(
        {
          name: title.trim() || source.name.slice(0, 80),
          albumId: source.id,
          size,
          zone: start.zone,
          action: workspaceId ? "draft" : "schedule",
          accountIds: [],
          rows: [
            {
              at: start.first,
              format: "photos",
              caption: "",
              assetIds: [],
              motion: "zoom_in",
              crop: "original",
              privacy: "private",
            },
          ],
        },
        count,
      );
      plan.rows.forEach((row, i) => {
        row.assetIds = groups[i] ?? [];
      });
      await begin(await api<SavedDays>("daySave", { workspaceId, id: key, revision: 0, plan }));
    });
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !busy) close();
      }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogTitle>{history ? (past ? "Past series" : "Series") : "Create Post Series"}</DialogTitle>
        <DialogDescription>
          {history
            ? past
              ? "Completed and cancelled series."
              : "Open a series to review its days."
            : "Choose a day, then click photos in the album. You can also ask the assistant to choose for you."}
        </DialogDescription>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {history ? (
          <>
            <Button variant="ghost" size="sm" className="w-fit" onClick={() => toggle(!past)}>
              <History />
              {past ? "Current series" : "Past series"}
            </Button>
            {!past &&
              drafts
                .filter((d) => !d.runId)
                .map((d) => (
                  <Button variant="outline" key={d.id} className="justify-between" onClick={() => begin(d)}>
                    {d.plan.name} · Draft <ArrowRight />
                  </Button>
                ))}
            {status.error ? (
              status.error.message
            ) : status.isLoading ? (
              "Loading…"
            ) : plans.length > 0 || past || !drafts.some((d) => !d.runId) ? (
              <Activity
                series={plans}
                busy={busy}
                open={(s) => {
                  const d = drafts.find((d) => d.runId === s.id);
                  if (d) begin(d);
                  else if (s.albumId && !s.albumId.startsWith("days:")) open(s.albumId);
                  else fail("Refresh to open the saved series.");
                }}
                update={(action, id) =>
                  run(async () => {
                    await api(action, { id, workspaceId });
                    await status.refetch();
                  })
                }
              />
            ) : null}
          </>
        ) : (
          <fieldset disabled={busy} className="grid min-w-0 gap-4">
            {!albumId && (
              <Field label="Album">
                <select className={field} value={sourceId} onChange={(e) => choose(e.target.value)}>
                  {choices.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                      {a.connected ? " · Simple Photo" : ""}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {!source && <p className={soft}>Choose photos from a single album to start a series.</p>}
            <Field label="Series name">
              <input
                className={field}
                maxLength={80}
                placeholder={source?.name}
                value={title}
                onChange={(e) => name(e.target.value)}
              />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Amount label="Days" max={12} value={count} change={days} />
              <Amount label="Photos per day" max={10} value={size} change={perDay} />
            </div>
            <Field label={"First day · " + start.zone}>
              <Time at={start.first} zone={start.zone} change={(first) => set({ ...start, first })} />
            </Field>
            {selected.length > 0 && (
              <div className="flex items-center gap-1">
                {selected.slice(0, 4).map((item) => (
                  <Photo key={item.id} item={item} className="size-10 rounded" />
                ))}
                <span className={soft}>
                  {selected.length} selected ·{" "}
                  {selected.length > count * size ? "Increase days or photos per day" : "Assigned in order"}
                </span>
              </div>
            )}
            <Button disabled={!source || selected.length > count * size} onClick={create}>
              {busy ? "Saving…" : "Choose photos"}
              <ArrowRight />
            </Button>
          </fieldset>
        )}
      </DialogContent>
    </Dialog>
  );
}
