"use client";

import { useEffect, useRef, useState } from "react";

import Link from "next/link";
import { useRouter } from "next/navigation";

import { PublicPreviewStatus } from "@/components/public-preview-status";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { trackEvent } from "@/lib/analytics/plausible";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { decodePreview, PREVIEW_KEY, PREVIEW_TTL } from "@/lib/preview/handoff";
import { recordPreviewStep } from "@/lib/preview/recovery";

/** Capture the fragment before auth; only an opaque local key enters the callback URL. */
export default function ImportPreviewPage() {
  const { copy } = useUiCopy();
  const router = useRouter();
  const started = useRef(false);
  const [backup, setBackup] = useState("");
  const [failure, setFailure] = useState<"invalid" | "storage">();
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const fragment = window.location.hash;
    window.history.replaceState(null, "", window.location.pathname);
    let preview;
    let id: string | undefined;
    try {
      preview = decodePreview(fragment);
      // Inside try: without randomUUID the page must still offer the copy fallback.
      id = crypto.randomUUID();
      trackEvent("Preview Received", {
        arm: preview.arm ?? "off",
        placement: preview.placement ?? "unknown",
        source: preview.source ?? "post-preview",
        platform: preview.variants[0].platform,
      });
      for (const key of Object.keys(localStorage)) {
        if (!key.startsWith(PREVIEW_KEY)) continue;
        try {
          if (JSON.parse(localStorage.getItem(key) || "{}").expiresAt > Date.now()) continue;
        } catch {
          /* Remove invalid entries. */
        }
        localStorage.removeItem(key);
      }
      localStorage.setItem(`${PREVIEW_KEY}${id}`, JSON.stringify({ preview, expiresAt: Date.now() + PREVIEW_TTL }));
      recordPreviewStep(id, preview, "saved", 0);
      router.replace(`/schedule?preview=${id}`);
    } catch {
      if (preview) {
        setBackup(preview.variants.flatMap((v) => [v.message, ...v.thread]).join("\n\n"));
        if (id) recordPreviewStep(id, preview, "failed", 0);
      }
      setFailure(preview ? "storage" : "invalid");
    }
  }, [router]);
  const message =
    failure === "invalid"
      ? copy("Preview not found. Reopen it from the preview tool in this browser.")
      : failure === "storage"
        ? copy(
            "We could not save this preview in your browser. Keep the preview tool open, copy your text, and paste it into SimplePost after signing in.",
          )
        : copy("Saving your text before sign-in…");
  return (
    <PublicPreviewStatus title={copy("Bring your preview to SimplePost")} message={message}>
      {backup && (
        <Textarea
          readOnly
          aria-label={copy("Your preview draft is ready")}
          rows={8}
          onFocus={(e) => e.currentTarget.select()}
          value={backup}
        />
      )}
      {failure && (
        <Button asChild className="h-auto whitespace-normal">
          <Link href="/schedule">{copy("Continue to the composer")}</Link>
        </Button>
      )}
    </PublicPreviewStatus>
  );
}
