import { useState } from "react";

import { AlertCircle, LoaderCircle, Sparkles } from "lucide-react";

import { useMediaRequest, type Item, type Shelf } from "./client";

const badges = {
  ready: ["Analyzed with AI", Sparkles],
  missing: ["Not analyzed with AI", null],
  pending: ["AI analysis in progress", LoaderCircle],
  failed: ["AI analysis failed", AlertCircle],
} as const;

export function AnalysisBadge({ state }: { state: NonNullable<Item["analysisState"]> }) {
  const [label, Icon] = badges[state];
  if (!Icon) return <span className="sr-only">{label}</span>;
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="inline-flex text-white/85 drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]">
      <Icon
        aria-hidden
        className={
          "size-3.5 " + (state === "pending" ? "motion-safe:animate-spin" : state === "failed" ? "text-amber-300" : "")
        }
      />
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
  const mediaRequest = useMediaRequest();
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
              className="font-medium text-foreground underline underline-offset-4 enabled:cursor-pointer disabled:opacity-60">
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
