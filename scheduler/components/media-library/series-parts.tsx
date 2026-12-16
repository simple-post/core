import { useEffect, useState, type ReactNode } from "react";

import { ArrowLeft, ArrowRight, Film, Images, LoaderCircle, Play } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { Batch, Destination, PlanSummary } from "@/lib/media-series/plan";
import { localDateTime, scheduledInstant } from "@/lib/posting/local-date-time";

import type { Item } from "./client";

export const field =
  "h-9 w-full min-w-0 rounded-lg border bg-background px-2.5 text-sm font-normal text-foreground outline-none [color-scheme:dark] focus:ring-2 focus:ring-ring disabled:opacity-60";
export const soft = "text-xs leading-relaxed text-muted-foreground";
export const shortDate = (at: string) =>
  new Date(at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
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
export function Account({
  accounts,
  id,
  change,
}: {
  accounts: Destination[];
  id: string;
  change: (id: string) => void;
}) {
  return (
    <select aria-label="Social account" className={field} value={id} onChange={(e) => change(e.target.value)}>
      {accounts.length === 0 && <option value="">Connect an account first</option>}
      {accounts.map((a) => (
        <option key={a.id} value={a.id}>
          {a.platform} · {a.label}
        </option>
      ))}
    </select>
  );
}
export function Time({ at, zone, change }: { at: string; zone: string; change: (v: string) => void }) {
  return (
    <input
      aria-label="Planned time"
      className={field}
      type="datetime-local"
      value={localDateTime(new Date(at), zone)}
      onChange={(e) => {
        try {
          change(scheduledInstant(e.target.value, zone));
          e.target.setCustomValidity("");
        } catch (error) {
          e.target.setCustomValidity((error as Error).message);
          e.target.reportValidity();
        }
      }}
    />
  );
}
export function Format({
  video,
  format,
  change,
}: {
  video: boolean;
  format: Batch["format"];
  change: (v: Batch["format"]) => void;
}) {
  return (
    <div className="flex rounded-lg border bg-muted/50 p-1">
      {(["photos", "video"] as const).map((f) => (
        <button
          type="button"
          key={f}
          disabled={!video && f === "video"}
          aria-pressed={f === format}
          className="flex h-8 flex-1 cursor-pointer items-center justify-center gap-2 rounded-md text-xs font-medium text-muted-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-sm disabled:cursor-not-allowed disabled:opacity-40"
          onClick={() => change(f)}>
          {f === "photos" ? (
            <>
              <Images size={15} /> Photos
            </>
          ) : (
            <>
              <Film size={15} /> Video
            </>
          )}
        </button>
      ))}
    </div>
  );
}
export function Strip({ row, items, change }: { row: Batch; items: Item[]; change?: (ids: string[]) => void }) {
  const [active, setActive] = useState(0);
  function move(i: number) {
    const ids = [...row.assetIds];
    const [id] = ids.splice(active, 1);
    ids.splice(i, 0, id);
    change?.(ids);
    setActive(i);
  }
  return (
    <div className="min-w-0">
      <div className={"flex gap-2 overflow-auto " + (change ? "p-1" : "")}>
        {row.assetIds.map((id, i) => {
          const file = items.find((a) => a.id === id);
          const photo = (
            <img
              className="size-full rounded-lg object-cover"
              alt={file?.name ?? ""}
              src={file?.thumbnailUrl || file?.url || undefined}
            />
          );
          return change ? (
            <button
              type="button"
              key={id}
              aria-label={"Photo " + (i + 1)}
              aria-pressed={i === active}
              onClick={() => setActive(i)}
              className={
                "relative shrink-0 cursor-pointer rounded-lg aria-pressed:ring-2 aria-pressed:ring-foreground aria-pressed:ring-offset-2 aria-pressed:ring-offset-card " +
                (row.format === "video"
                  ? "h-44 aspect-[9/16]"
                  : row.crop === "square"
                    ? "size-36"
                    : row.crop === "portrait"
                      ? "h-40 aspect-[4/5]"
                      : "h-36 w-auto max-w-56 [&_img]:w-auto [&_img]:max-w-56 [&_img]:object-contain")
              }>
              {photo}
              {!i && (
                <span className="absolute bottom-1 left-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white">
                  {row.format === "video" ? "Opening" : "Cover"}
                </span>
              )}
            </button>
          ) : (
            <div key={id} className="size-14 shrink-0">
              {photo}
            </div>
          );
        })}
      </div>
      {change && row.assetIds.length > 1 && (
        <div className="mt-1 flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            aria-label="Move earlier"
            disabled={!active}
            onClick={() => move(active - 1)}>
            <ArrowLeft />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Move later"
            disabled={active === row.assetIds.length - 1}
            onClick={() => move(active + 1)}>
            <ArrowRight />
          </Button>
          <Button variant="ghost" size="sm" disabled={!active} onClick={() => move(0)}>
            {row.format === "video" ? "Start here" : "Make cover"}
          </Button>
        </div>
      )}
    </div>
  );
}
export function Render({ row }: { row: Batch }) {
  const [state, set] = useState("");
  const [error, fail] = useState("");
  useEffect(() => {
    if (state !== "busy") return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const { url } = await api<{ url: string | null }>("render", { row });
        if (!live) return;
        if (url) set(url);
        else timer = setTimeout(check, 4500);
      } catch (error_) {
        if (live) {
          fail((error_ as Error).message);
          set("");
        }
      }
    }
    void check();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [state, row]);
  return (
    <div>
      {state && state !== "busy" ? (
        <video controls playsInline src={state} className="mx-auto max-h-64 rounded-xl" />
      ) : (
        <Button
          variant="outline"
          size="sm"
          disabled={state === "busy" || row.assetIds.length < 2}
          onClick={() => {
            fail("");
            set("busy");
          }}>
          {state === "busy" ? <LoaderCircle className="animate-spin" /> : <Play />}{" "}
          {state === "busy" ? "Rendering…" : "Render preview"} · {row.assetIds.length * 2}s
        </Button>
      )}
      {error && <p role="alert">{error}</p>}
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
    <div className="mx-auto max-w-3xl space-y-3 p-5 sm:p-8">
      <p className={soft}>Pausing or stopping leaves existing posts in the calendar or team workspace.</p>
      {series.length === 0 && <p>No series yet.</p>}
      {series.map((s) => (
        <div key={s.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-4">
          <div>
            <p className="font-semibold">
              {s.name}{" "}
              <span className="ml-1 rounded-full bg-muted px-2 py-1 text-xs font-medium capitalize">{s.status}</span>
            </p>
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
