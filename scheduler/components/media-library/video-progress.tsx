export function VideoProgress({ stage, done, total }: { stage?: string | null; done?: number; total?: number }) {
  const label =
    stage === "ready"
      ? "Loading video…"
      : stage === "rendering"
        ? "Rendering video…"
        : stage === "queued"
          ? "Waiting for renderer…"
          : "Preparing photos…";
  const measured = done !== undefined && total !== undefined && total > 0;
  return (
    <div role="status" className="w-56 max-w-full space-y-2 text-xs text-muted-foreground">
      <div className="flex items-center justify-between gap-2">
        <span>{label}</span>
        {measured && (
          <span className="tabular-nums">
            {done} of {total}
          </span>
        )}
      </div>
      <div
        role="progressbar"
        aria-label="Video preview progress"
        aria-valuemin={0}
        aria-valuemax={measured ? total : undefined}
        aria-valuenow={measured ? done : undefined}
        className="h-1.5 overflow-hidden rounded-full bg-foreground/10">
        {measured ? (
          <div
            className="h-full rounded-full bg-primary motion-safe:transition-[width]"
            style={{ width: (100 * done) / total + "%" }}
          />
        ) : (
          <div className="h-full w-2/5 rounded-full bg-primary motion-safe:animate-[series-render_1.6s_ease-in-out_infinite] motion-reduce:w-full motion-reduce:bg-primary/40" />
        )}
      </div>
    </div>
  );
}
