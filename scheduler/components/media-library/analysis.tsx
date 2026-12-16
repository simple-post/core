import { useState } from "react";

import { Check, Minus, LoaderCircle, AlertCircle, Sparkles } from "lucide-react";

import { mediaRequest, type Item, type Shelf } from "./client";

const badges = {
  ready: ["Analyzed with AI", Check],
  missing: ["Not analyzed with AI", Minus],
  pending: ["AI analysis in progress", LoaderCircle],
  failed: ["AI analysis failed", AlertCircle],
} as const;

export function AnalysisBadge({ state }: { state: NonNullable<Item["analysisState"]> }) {
  const [label, Icon] = badges[state];
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={
        "absolute top-2 left-2 inline-flex items-center gap-0.5 rounded-md bg-black/70 px-1.5 py-1 text-[10px] leading-none font-semibold text-white " +
        (state === "ready" ? "" : "ring-1 ring-inset ring-white/40")
      }>
      <Icon
        aria-hidden
        className={
          "size-3 " +
          (state === "pending"
            ? "motion-safe:animate-spin"
            : state === "ready"
              ? "text-lime-300"
              : state === "failed"
                ? "text-amber-300"
                : "text-white")
        }
        strokeWidth={2.5}
      />
      AI
    </span>
  );
}

export function AnalysisNotice({
  data,
  albumId,
  settings,
  refresh,
}: {
  data: Shelf;
  albumId: string;
  settings: () => void;
  refresh: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const counts = data.coverage;
  if (!counts) return null;
  const n = counts.missing + counts.failed;
  if (!n || (!data.consent && !counts.ready)) return null;
  const available = Math.min(n, data.ai.monthlyRemaining);
  async function analyze() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await mediaRequest({ action: "analyze", missingOnly: true, albumId: albumId || undefined });
      await refresh();
    } catch (error_) {
      setError((error_ as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
      <span className="inline-flex items-center gap-2">
        <Sparkles className="size-3.5" />
        {n} {n === 1 ? "file" : "files"} without AI analysis
      </span>
      {data.consent ? (
        data.ai.configured ? (
          available ? (
            <button
              type="button"
              disabled={busy}
              onClick={analyze}
              className="font-medium text-foreground underline underline-offset-4 disabled:opacity-60">
              {busy ? "Queuing…" : available < n ? "Analyze " + available + " remaining this month" : "Analyze missing"}
            </button>
          ) : (
            <span>Monthly AI limit reached</span>
          )
        ) : (
          <span>AI unavailable</span>
        )
      ) : (
        <button type="button" className="font-medium text-foreground underline underline-offset-4" onClick={settings}>
          AI settings
        </button>
      )}
      {error && (
        <span role="alert" className="text-destructive">
          {error}
        </span>
      )}
    </div>
  );
}
