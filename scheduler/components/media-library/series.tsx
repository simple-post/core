import { useContext, useState } from "react";

import { useQuery } from "@tanstack/react-query";
import { History, ArrowRight } from "lucide-react";

import { MediaContext } from "@/components/partner-context";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { newPlan, distribute, type SavedDays } from "@/lib/media-series/days";
import { maxDayPhotos, type Settings, type PlanSummary } from "@/lib/media-series/plan";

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
  const { copy } = useUiCopy();
  return (
    <div className="flex flex-wrap gap-3">
      <Field label={copy("First post")}>
        <Time at={settings.first} zone={settings.zone} change={(first) => change({ first })} />
      </Field>
      <Field label={copy("Frequency")}>
        <select className={field} value={settings.days} onChange={(e) => change({ days: Number(e.target.value) })}>
          {Array.from({ length: 90 }, (_, i) => (
            <option key={i} value={i + 1}>
              {i === 0
                ? copy("Daily")
                : i === 6
                  ? copy("Weekly")
                  : copy("Every {{count, number}} days", { count: i + 1 })}
            </option>
          ))}
        </select>
      </Field>
    </div>
  );
}
export function progressInterval(plans?: PlanSummary[]) {
  return plans?.some((s) => s.status === "active" && s.pending?.length) ? 1000 : 120_000;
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
  const { copy } = useUiCopy();
  const ctx = useContext(MediaContext);
  const workspaceId = ctx?.workspaceId ?? null;
  const history = activity !== undefined;
  const status = useQuery({
    queryKey: ["media-library", ctx?.userId, ctx?.workspaceId, "series-notice"],
    queryFn: () => api<PlanSummary[]>("status", { workspaceId }),
    enabled: history,
    refetchInterval: (q) => (history ? progressInterval(q.state.data) : false),
  });
  const [past, toggle] = useState(false);
  const [busy, work] = useState(false),
    [error, fail] = useState("");
  const choices = albums.filter(
    (a) => !a.series && selected.every((i) => i.memberships.some((m) => m.albumId === a.id)),
  );
  const [chosen, choose] = useState<string>();
  const sourceId = chosen ?? (choices.some((a) => a.id === albumId) ? albumId : (choices[0]?.id ?? ""));
  const source = choices.find((a) => a.id === sourceId);
  const tooMany = selected.length > 3 * maxDayPhotos;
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
      fail(copy((error_ as Error).message));
    } finally {
      work(false);
    }
  }
  function create() {
    if (!source) return;
    return run(async () => {
      const plan = newPlan(
        title.trim() || source.name,
        source.id,
        start.zone,
        start.first,
        distribute(selected.map((i) => i.id)),
        !!workspaceId,
      );
      await begin(
        await api<SavedDays>("daySave", { workspaceId, id: key, revision: 0, plan, seed: selected.length === 0 }),
      );
    });
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !busy) close();
      }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogTitle>
          {history ? (past ? copy("Past series") : copy("Series")) : copy("Create Post Series")}
        </DialogTitle>
        <DialogDescription>
          {history
            ? past
              ? copy("Completed and cancelled series.")
              : copy("Open a series to review its days.")
            : copy("Start with three days. Change the picks, add days or ask the assistant to help.")}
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
              {past ? copy("Current series") : copy("Past series")}
            </Button>
            {!past &&
              drafts
                .filter((d) => !d.runId)
                .map((d) => (
                  <Button key={d.id} variant="outline" className="min-w-0 justify-between" onClick={() => begin(d)}>
                    <span className="truncate">
                      {d.plan.name} · {copy("Draft")}
                    </span>{" "}
                    <ArrowRight />
                  </Button>
                ))}
            {status.error ? (
              copy(status.error.message)
            ) : status.isLoading ? (
              copy("Loading…")
            ) : plans.length > 0 || past || !drafts.some((d) => !d.runId) ? (
              <Activity
                series={plans}
                busy={busy}
                open={(s) => {
                  const d = drafts.find((d) => d.runId === s.id);
                  if (d) begin(d);
                  else if (s.albumId && !s.albumId.startsWith("days:")) open(s.albumId);
                  else fail(copy("Refresh to open the saved series."));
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
            <Field label={copy("Album")}>
              <select className={field} value={sourceId} onChange={(e) => choose(e.target.value)}>
                {choices.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                    {a.connected ? " · Simple Photo" : ""}
                  </option>
                ))}
              </select>
            </Field>
            {!source && <p className={soft}>{copy("Choose photos from a single album to start a series.")}</p>}
            <Field label={copy("Series name")}>
              <input
                className={field}
                maxLength={80}
                placeholder={source?.name}
                value={title}
                onChange={(e) => name(e.target.value)}
              />
            </Field>
            <Field label={copy("First day · {{zone}}", { zone: start.zone })}>
              <Time at={start.first} zone={start.zone} change={(first) => set({ ...start, first })} />
            </Field>
            {selected.length > 0 && (
              <div className="flex items-center gap-1">
                {selected.slice(0, 4).map((item) => (
                  <Photo key={item.id} item={item} className="size-10 rounded" />
                ))}
                <span className={soft}>
                  {copy("{{count, number}} selected", { count: selected.length })} ·{" "}
                  {tooMany
                    ? copy("Select up to {{count, number}} to start", { count: maxDayPhotos * 3 })
                    : copy("Assigned in order")}
                </span>
              </div>
            )}
            <Button disabled={!source || tooMany} onClick={create}>
              {busy ? copy("Saving…") : copy("Choose photos")}
              <ArrowRight />
            </Button>
          </fieldset>
        )}
      </DialogContent>
    </Dialog>
  );
}
