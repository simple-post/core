"use client";
import { useCallback, useContext, useEffect, useRef, useState } from "react";

import { useRouter } from "next/navigation";

import { format } from "date-fns";
import { Loader2 } from "lucide-react";

import { PartnerUserContext } from "@/components/partner-context";
import { usePostDraft } from "@/components/post-draft-context";
import { Button } from "@/components/ui/button";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { MediaFile } from "@/types";

type ImportResult = {
  media: MediaFile[];
  accountIds: string[];
  message: string;
  postingMode: "now" | "draft" | "schedule";
  scheduledFor?: string;
};
export function PhotoComposerImport({ id }: { id: string }) {
  const { copy } = useUiCopy();
  const router = useRouter();
  const user = useContext(PartnerUserContext);
  const { hasDraftContent, isHydrated, importDraft } = usePostDraft();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const started = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const start = useCallback(async () => {
    if (started.current || !user || !isHydrated) return;
    started.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/partner-link/library", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "composer-handoff", id }),
      });
      if (!response.ok) {
        const failure = await response.json().catch(() => null);
        throw new Error(failure?.error || "Could not open this gallery selection.");
      }
      const data: ImportResult = await response.json();
      if (!mounted.current) return;
      const date = data.scheduledFor ? new Date(data.scheduledFor) : null;
      importDraft({
        message: data.message,
        media: data.media.map((file) => ({ ...file, id: crypto.randomUUID() })),
        selectedAccountIds: data.accountIds,
        postingMode: data.postingMode,
        scheduledDate: date ? format(date, "yyyy-MM-dd") : "",
        scheduledTime: date ? format(date, "HH:mm") : "",
      });
      router.replace("/schedule", { scroll: false });
    } catch (error_) {
      if (mounted.current) {
        setError(error_ instanceof Error ? error_.message : "Could not import media.");
        setBusy(false);
      }
    }
  }, [id, user, isHydrated, importDraft, router]);
  useEffect(() => {
    if (!hasDraftContent) void start();
  }, [hasDraftContent, start]);
  return (
    <section className="space-y-3 rounded-xl border bg-card p-5">
      <h2 className="font-semibold">{copy("Open selection from Simple Photo")}</h2>
      {user ? (
        busy || !isHydrated ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Loader2 className="size-4 animate-spin" />
            {copy("Preparing your media and post settings…")}
          </p>
        ) : error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : hasDraftContent ? (
          <p className="text-sm text-muted-foreground">
            {copy("You have an unfinished post in this composer. Replace it with the selection from Simple Photo?")}
          </p>
        ) : null
      ) : (
        <p>{copy("This connection is unavailable for the signed-in account.")}</p>
      )}
      {!busy && isHydrated && (
        <div className="flex gap-2">
          <Button type="button" variant="outline" onClick={() => router.replace("/schedule")}>
            {copy("Back to composer")}
          </Button>
          {user && (error || hasDraftContent) && (
            <Button
              type="button"
              onClick={() => {
                started.current = false;
                void start();
              }}>
              {error ? copy("Retry import") : copy("Replace unfinished post")}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
