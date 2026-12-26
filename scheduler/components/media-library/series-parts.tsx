import { useState, type ReactNode } from "react";

import { DateTimeField } from "@/components/schedule-date-time-picker";
import { Button } from "@/components/ui/button";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { Batch, PlanSummary } from "@/lib/media-series/plan";
import { localDateTime, scheduledInstant } from "@/lib/posting/local-date-time";
import { cn } from "@/lib/utils";

import type { Item } from "./client";

export const field =
  "h-9 w-full min-w-0 rounded-lg border bg-background px-2.5 text-sm font-normal text-foreground outline-none [color-scheme:dark] focus:ring-2 focus:ring-ring disabled:opacity-60";
export const soft = "text-xs leading-relaxed text-muted-foreground";
export const shortDate = (at: string, timeZone?: string) =>
  new Date(at).toLocaleString(undefined, {
    timeZone,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
export async function api<T>(action: string, data: object = {}): Promise<T> {
  const response = await fetch("/api/media/series", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, ...data }),
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "Could not update the series.");
  return body;
}
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="grid min-w-0 gap-1.5 text-xs font-medium">
      {label}
      {children}
    </label>
  );
}
export function Time({ at, zone, change }: { at: string; zone: string; change: (v: string) => void }) {
  const [error, setError] = useState("");
  return (
    <div className="min-w-0">
      <DateTimeField
        timeZone={zone}
        value={localDateTime(new Date(at), zone)}
        onChange={(next) => {
          try {
            change(scheduledInstant(next, zone));
            setError("");
          } catch (error) {
            setError((error as Error).message);
          }
        }}
      />
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
export function Photo({ item, className }: { item?: Item; className?: string }) {
  return (
    <img
      alt={item?.description || ""}
      src={item?.thumbnailUrl || item?.url || undefined}
      loading="lazy"
      draggable={false}
      className={cn("bg-muted object-cover", className)}
    />
  );
}
export function Strip({ row, items }: { row: Batch; items: Item[] }) {
  return (
    <div className="flex gap-2 overflow-auto">
      {row.assetIds.map((id) => {
        const file = items.find((a) => a.id === id);
        return (
          <img
            key={id}
            className="size-16 shrink-0 rounded-md object-cover"
            alt={file?.description ?? ""}
            src={file?.thumbnailUrl || file?.url || undefined}
          />
        );
      })}
    </div>
  );
}
function progressLabel(item: NonNullable<PlanSummary["pending"]>[number], status: string) {
  if (item.error) return item.error;
  if (status === "paused") return "Paused";
  if (item.video) return "Preparing video";
  if (item.prepared === undefined) return item.day ? "Queued" : "Preparing photos";
  if (item.prepared === item.total) return "Validating post…";
  return "Preparing photos · " + item.prepared + " of " + item.total;
}
function Preparation({ series }: { series: PlanSummary }) {
  const queue = series.pending;
  if (!queue?.length || series.status !== "active") return null;
  const partial = queue.reduce((n, p) => n + (!p.error && p.total ? (p.prepared ?? 0) / (p.total + 1) : 0), 0);
  const percent = Math.floor((100 * (series.count + partial)) / (series.count + queue.length));
  return (
    <div
      role="progressbar"
      className="mt-2 mb-1 h-1.5 overflow-hidden rounded-full bg-foreground/10"
      aria-label="Series preparation"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}>
      <div className="h-full rounded-full bg-primary motion-safe:transition-[width]" style={{ width: percent + "%" }} />
    </div>
  );
}
export function Activity({
  series,
  update,
  busy,
  open,
}: {
  series: PlanSummary[];
  update: (action: string, id: string) => void;
  busy: boolean;
  open?: (s: PlanSummary) => void;
}) {
  const { copy } = useUiCopy();
  function outcome({ action, count, pending }: PlanSummary) {
    if (pending?.length) {
      const progress = { completed: count, count: count + pending.length };
      if (action === "draft") return copy("{{completed, number}} of {{count, number}} drafts created", progress);
      if (action === "review") return copy("{{completed, number}} of {{count, number}} sent for approval", progress);
      return copy("{{completed, number}} of {{count, number}} scheduled", progress);
    }
    if (action === "draft") return copy("{{count, number}} drafts created", { count });
    if (action === "review") return copy("{{count, number}} sent for approval", { count });
    return copy("{{count, number}} scheduled", { count });
  }
  return (
    <div className="min-w-0 space-y-3">
      {series.length === 0 && <p>No series yet.</p>}
      {series.map((s) => (
        <div key={s.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-4">
          <div className="min-w-0 flex-1">
            <p className="font-semibold">
              {s.name}{" "}
              <span className="ml-1 rounded-full bg-muted px-2 py-1 text-xs font-medium capitalize">
                {s.hasDrafts
                  ? "Drafts"
                  : s.inFlight
                    ? s.action === "review"
                      ? "In review or scheduled"
                      : "Scheduled"
                    : s.status}
              </span>
            </p>
            {s.brief && <p className="my-1 max-w-prose break-words text-sm text-muted-foreground">{s.brief}</p>}
            <p className={soft}>
              {outcome(s)}
              {s.repeat && s.status === "active" ? " · Next check " + shortDate(s.nextAt) : ""}
            </p>
            <Preparation series={s} />
            {!!s.outputs?.length && (
              <div className="mt-2 flex flex-wrap gap-2">
                {s.outputs.map((o) =>
                  o.missing ? (
                    <span key={o.postId} className={soft}>
                      {o.day ? "Day " + o.day : shortDate(o.slot)} · Post deleted
                    </span>
                  ) : (
                    <a
                      key={o.postId}
                      href={
                        "/posts/" +
                        encodeURIComponent(o.postId) +
                        (s.workspaceId ? "?workspace=" + encodeURIComponent(s.workspaceId) : "")
                      }
                      className="rounded border px-2 py-1 text-xs hover:bg-muted">
                      {o.day ? "Day " + o.day + " · " : ""}
                      {shortDate(o.slot)} ↗
                    </a>
                  ),
                )}
              </div>
            )}
            {s.status !== "cancelled" &&
              s.pending?.map((item, i) => (
                <p key={i} className={item.error ? "mt-2 text-xs text-amber-700 dark:text-amber-300" : soft}>
                  {item.day ? "Day " + item.day + " · " : ""}
                  {shortDate(item.slot)} · {progressLabel(item, s.status)}
                </p>
              ))}
            {s.error && s.albumId?.startsWith("days:") && !!s.outputs?.length && (
              <p className={soft}>If an update fails, its previous post stays on the calendar.</p>
            )}
            {s.error && !s.pending?.some((item) => item.error === s.error) && (
              <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">{s.error}</p>
            )}
          </div>
          <div className="flex gap-2">
            {open && s.albumId && (
              <Button variant="outline" size="sm" onClick={() => open(s)}>
                Open
              </Button>
            )}
            {["failed", "paused", "waiting"].includes(s.status) && (
              <Button size="sm" disabled={busy} onClick={() => update("resume", s.id)}>
                {s.status === "failed" ? "Retry" : "Resume"}
              </Button>
            )}
            {s.repeat && s.status === "active" && (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => update("pause", s.id)}>
                Pause repeats
              </Button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
