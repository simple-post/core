import { useContext, useState } from "react";

import { useQuery } from "@tanstack/react-query";
import { AlertCircle, LoaderCircle, Sparkles } from "lucide-react";

import { MediaContext } from "@/components/partner-context";
import { Button } from "@/components/ui/button";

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

type Counts = NonNullable<Shelf["coverage"]>;

function total(counts: Counts) {
  return counts.ready + counts.pending + counts.failed + counts.missing;
}

function AnalysisProgress({ counts, label }: { counts: Counts; label: string }) {
  const count = total(counts);
  const percent = Math.floor((100 * counts.ready) / count);
  return (
    <div className="min-w-0 flex-1 space-y-1.5 text-xs text-muted-foreground">
      <div className="flex items-center justify-between gap-2 tabular-nums">
        <span>
          {counts.ready} of {count} analyzed
        </span>
        <span>{percent}%</span>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={count}
        aria-valuenow={counts.ready}
        className="h-1.5 overflow-hidden rounded-full bg-foreground/10">
        <div
          className="h-full rounded-full bg-primary motion-safe:transition-[width]"
          style={{ width: (100 * counts.ready) / count + "%" }}
        />
      </div>
    </div>
  );
}

function useAnalyzeMissing(albumId: string, refresh: () => void | Promise<void>) {
  const mediaRequest = useMediaRequest();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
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
  return { busy, error, analyze };
}

export function AssistantAnalysis({
  albumId,
  data,
  allMedia,
  refresh,
  children,
}: {
  albumId: string;
  data: Shelf;
  allMedia: boolean;
  refresh: () => void | Promise<void>;
  children: React.ReactNode;
}) {
  const mediaRequest = useMediaRequest();
  const scope = useContext(MediaContext);
  const [skip, setSkip] = useState(false);
  const { busy, error, analyze } = useAnalyzeMissing(albumId, refresh);
  // In All media the chat targets just one album. Never queue the whole
  // workspace or infer this album's progress from the visible thumbnails.
  const scoped =
    allMedia && !!data.consent && data.ai.configured && (!data.coverage || data.coverage.ready < total(data.coverage));
  const album = useQuery({
    queryKey: ["media-library", scope?.userId, scope?.workspaceId, "assistant-coverage", albumId],
    enabled: scoped,
    queryFn: async () => {
      const result = await mediaRequest<Shelf>({ action: "list", albumId, offset: 0 });
      return result.coverage ?? null;
    },
    retry: false,
    refetchInterval: (q) => (q.state.data?.pending ? 4000 : false),
  });
  const counts = scoped ? album.data : data.coverage;
  const complete = counts && counts.ready === total(counts);
  // A bypass only lasts for this batch in the open album.
  if (skip && complete) setSkip(false);
  if (!data.consent || !data.ai.configured || complete) return children;
  if (!counts && !skip) {
    return (
      <div className="space-y-3 p-4 text-sm">
        {scoped && album.isPending ? (
          <p role="status">Checking analysis…</p>
        ) : (
          <>
            <p>Couldn’t check which files have been analyzed.</p>
            <Button type="button" className="w-full" onClick={() => (scoped ? void album.refetch() : void refresh())}>
              Retry
            </Button>
            <Button type="button" variant="outline" className="w-full" onClick={() => setSkip(true)}>
              Continue without analysis
            </Button>
          </>
        )}
      </div>
    );
  }
  if (!counts) return children;
  const missing = counts.missing + counts.failed;
  const available = Math.min(missing, data.ai.monthlyRemaining);
  const progress = <AnalysisProgress label="Album analysis" counts={counts} />;
  if (skip)
    return (
      <>
        {counts.pending > 0 && <div className="border-b px-4 py-3">{progress}</div>}
        {children}
      </>
    );
  return (
    <div className="min-h-0 overflow-y-auto p-4">
      <div className="space-y-4 rounded-xl border bg-muted/40 p-4">
        <Sparkles className="size-5 text-primary" aria-hidden />
        <div className="space-y-1.5">
          <h3 className="text-base font-semibold leading-snug">
            {missing ? "Not all files are analyzed" : "Analyzing your album"}
          </h3>
          <p className="text-sm leading-relaxed text-muted-foreground">
            {missing
              ? "Analyze the remaining files to help the assistant find the right photos. It may miss matches if you skip this step."
              : "Analysis is running in the background. The assistant may miss matches until it finishes."}
          </p>
        </div>
        {progress}
        {counts.failed > 0 && (
          <p className="text-xs text-muted-foreground">
            Analysis failed for {counts.failed} {counts.failed === 1 ? "file" : "files"}.
          </p>
        )}
        {missing > available && (
          <p className="text-xs text-muted-foreground">
            {available
              ? "Your monthly allowance covers " + available + (available === 1 ? " more file." : " more files.")
              : "Monthly AI limit reached."}
          </p>
        )}
        <div className="space-y-2">
          {missing > 0 && (
            <Button type="button" className="w-full" disabled={busy || !available} onClick={analyze}>
              {busy ? <LoaderCircle className="animate-spin" /> : <Sparkles />}
              {busy
                ? "Queuing…"
                : available && available < missing
                  ? "Analyze " + available + (available === 1 ? " file" : " files")
                  : "Analyze all"}
            </Button>
          )}
          <Button type="button" variant="outline" className="w-full px-2" onClick={() => setSkip(true)}>
            Continue without analysis
          </Button>
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
    </div>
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
  const { busy, error, analyze } = useAnalyzeMissing(albumId, refresh);
  const counts = data.coverage;
  if (!counts) return null;
  const n = counts.missing + counts.failed;
  const pending = !!(counts.pending && data.consent && data.ai.configured);
  if (!pending && (!n || (!data.consent && !counts.ready))) return null;
  const available = Math.min(n, data.ai.monthlyRemaining);
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
      {pending && (
        <div className="w-full">
          <AnalysisProgress label={albumId ? "Album analysis" : "All media analysis"} counts={counts} />
        </div>
      )}
      {n > 0 && (
        <>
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
                  {busy
                    ? "Queuing…"
                    : available < n
                      ? "Analyze " + available + " remaining this month"
                      : "Analyze missing"}
                </button>
              ) : (
                <span>Monthly AI limit reached</span>
              )
            ) : (
              <span>AI unavailable</span>
            )
          ) : (
            <button
              type="button"
              className="cursor-pointer font-medium text-foreground underline underline-offset-4"
              onClick={settings}>
              AI settings
            </button>
          )}
        </>
      )}
      {error && (
        <span role="alert" className="text-destructive">
          {error}
        </span>
      )}
    </div>
  );
}
