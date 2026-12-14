"use client";

import { useEffect, useRef, useState } from "react";

import Link from "next/link";
import { useRouter } from "next/navigation";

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
  const [failed, setFailed] = useState(false);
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
      setFailed(true);
    }
  }, [router]);
  return (
    <main className="mx-auto max-w-xl p-8">
      <h1 className="text-2xl font-semibold">{copy("Bring your preview to SimplePost")}</h1>
      <p role="status" className="my-4">
        {failed
          ? copy(
              "We could not save this preview in your browser. Keep the preview tool open, copy your text, and paste it into SimplePost after signing in.",
            )
          : copy("Saving your text before sign-in…")}
      </p>
      {backup && (
        <textarea
          readOnly
          aria-label={copy("Your preview draft is ready")}
          className="w-full"
          rows={8}
          onFocus={(e) => e.currentTarget.select()}
          value={backup}
        />
      )}
      {failed && (
        <Link className="underline" href="/schedule">
          {copy("Continue to the composer")}{" "}
        </Link>
      )}
    </main>
  );
}
