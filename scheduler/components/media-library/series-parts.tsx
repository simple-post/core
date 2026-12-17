import { useState, type ReactNode } from "react";

import { DateTimeField } from "@/components/schedule-date-time-picker";
import { Button } from "@/components/ui/button";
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
      alt={item?.description || item?.name || ""}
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
            alt={file?.name ?? ""}
            src={file?.thumbnailUrl || file?.url || undefined}
          />
        );
      })}
    </div>
  );
}
export function Activity({
  series,
  update,
  busy,
}: {
  series: PlanSummary[];
  update: (action: string, id: string) => void;
  busy: boolean;
}) {
  const [stopping, stop] = useState("");
  return (
    <div className="min-w-0 space-y-3">
      <p className={soft}>Pausing or stopping leaves existing posts in the calendar or team workspace.</p>
      {series.length === 0 && <p>No series yet.</p>}
      {series.map((s) => (
        <div key={s.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-4">
          <div>
            <p className="font-semibold">
              {s.name}{" "}
              <span className="ml-1 rounded-full bg-muted px-2 py-1 text-xs font-medium capitalize">
                {s.inFlight ? (s.action === "review" ? "In review or scheduled" : "Scheduled") : s.status}
              </span>
            </p>
            {s.brief && <p className="my-1 max-w-prose break-words text-sm text-muted-foreground">{s.brief}</p>}
            <p className={soft}>
              {s.count}
              {s.pending?.length ? " of " + (s.count + s.pending.length) : ""}{" "}
              {s.action === "draft" ? "drafts created" : s.action === "review" ? "sent for approval" : "scheduled"}
              {s.repeat && s.status === "active" ? " · Next check " + shortDate(s.nextAt) : ""}
            </p>
            {!!s.outputs?.length && (
              <div className="mt-2 flex flex-wrap gap-2">
                {s.outputs.map((o) => (
                  <a
                    key={o.postId}
                    href={
                      "/posts/" +
                      encodeURIComponent(o.postId) +
                      (s.workspaceId ? "?workspace=" + encodeURIComponent(s.workspaceId) : "")
                    }
                    className="rounded border px-2 py-1 text-xs hover:bg-muted">
                    {shortDate(o.slot)} ↗
                  </a>
                ))}
              </div>
            )}
            {s.status !== "cancelled" &&
              s.pending?.map((item, i) => (
                <p key={i} className={item.error ? "mt-2 text-xs text-amber-700 dark:text-amber-300" : soft}>
                  {shortDate(item.slot)} · {item.error || (s.status === "paused" ? "Paused" : "Preparing")}
                </p>
              ))}
            {s.error && !s.pending?.some((item) => item.error === s.error) && (
              <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">{s.error}</p>
            )}
          </div>
          {!["done", "cancelled"].includes(s.status) && (
            <div className="flex gap-1">
              {stopping === s.id ? (
                <>
                  <Button variant="ghost" size="sm" onClick={() => stop("")}>
                    Keep
                  </Button>
                  <Button variant="destructive" disabled={busy} size="sm" onClick={() => update("cancel", s.id)}>
                    Confirm stop
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    variant="outline"
                    disabled={busy}
                    size="sm"
                    onClick={() => update(s.status === "active" ? "pause" : "resume", s.id)}>
                    {s.status === "active"
                      ? "Pause"
                      : s.status === "waiting"
                        ? "Check now"
                        : s.status === "failed"
                          ? "Retry"
                          : "Resume"}
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => stop(s.id)}>
                    Stop
                  </Button>
                </>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
