import { useState } from "react";

import { useQuery } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";

import { Button } from "@/components/ui/button";

import { mediaRequest, type Album } from "./client";

type Proposal = {
  status: string;
  summary?: string;
  sections?: { title: string; items: { id: string; name: string; thumbnailUrl: string | null }[] }[];
};
export function Assistant({ album, refresh }: { album: Album; refresh: () => void }) {
  const [prompt, setPrompt] = useState("");
  const [jobId, setJob] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const preview = useQuery({
    queryKey: ["media-sort", album.id, jobId],
    enabled: !!jobId,
    queryFn: () => mediaRequest<Proposal>({ action: "preview", jobId, albumId: album.id }),
    retry: false,
    refetchInterval: (q) => (["queued", "processing"].includes(q.state.data?.status ?? "") ? 2500 : false),
  });
  async function run(action: string) {
    setBusy(true);
    setError("");
    try {
      const result = await mediaRequest<{ jobId?: string; status?: string }>({
        action,
        jobId,
        albumId: album.id,
        version: album.version,
        prompt,
      });
      if (result.status === "conflict") throw new Error("Album changed. Ask for a new proposal.");
      setJob(action === "sort" ? (result.jobId ?? "") : "");
      refresh();
    } catch (error_) {
      setError((error_ as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const data = preview.data;
  return (
    <details className="rounded-xl border bg-card p-3 text-sm">
      <summary className="cursor-pointer font-medium">
        <Sparkles className="mr-2 inline size-4" />
        Sorting assistant
      </summary>
      <div className="mt-3 flex flex-wrap gap-2">
        <input
          aria-label="Sorting instructions"
          className="min-w-40 flex-1 rounded-md border bg-background px-3 py-2"
          placeholder="Group by place and put the landscapes first"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
        />
        <Button type="button" disabled={busy || !prompt.trim()} onClick={() => run("sort")}>
          Suggest sections
        </Button>
        <Button type="button" variant="outline" disabled={busy} onClick={() => run("undo")}>
          Undo last sort
        </Button>
        <Button type="button" variant="outline" disabled={busy} onClick={() => run("analyze")}>
          Analyze missing files
        </Button>
      </div>
      {error && <p role="alert">{error}</p>}
      {jobId && (
        <div className="mt-3 space-y-3">
          {preview.isError ? (
            "Could not load a proposal."
          ) : data?.status === "ready" ? (
            <>
              <p>{data.summary}</p>
              {data.sections?.map((s, i) => (
                <div key={i}>
                  <strong>
                    {s.title} ({s.items.length})
                  </strong>
                  <div className="flex gap-1 overflow-x-auto">
                    {s.items.map((item) =>
                      item.thumbnailUrl ? (
                        <img
                          className="size-14 rounded object-cover"
                          key={item.id}
                          alt={item.name}
                          src={item.thumbnailUrl}
                        />
                      ) : (
                        <span key={item.id}>{item.name}</span>
                      ),
                    )}
                  </div>
                </div>
              ))}
              <Button type="button" disabled={busy} onClick={() => run("apply")}>
                Apply changes
              </Button>
            </>
          ) : (
            <span>{data?.status ?? "Preparing proposal…"}</span>
          )}
          <Button type="button" variant="ghost" onClick={() => setJob("")}>
            Dismiss
          </Button>
        </div>
      )}
    </details>
  );
}
