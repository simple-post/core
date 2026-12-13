"use client";

import { useEffect, useRef, useState } from "react";

import Link from "next/link";
import { useRouter } from "next/navigation";

import { useBillingStatus } from "@/hooks/use-billing";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { MediaFile } from "@/types";

import { usePostDraft } from "./post-draft-context";
import { Button } from "./ui/button";

export function PhotoVideoComposerImport({ id, revision }: { id: string; revision: string | null }) {
  const { copy } = useUiCopy();
  const router = useRouter();
  const { data: billing } = useBillingStatus();
  const { isHydrated, media: draftMedia, setMedia, setPostingMode } = usePostDraft();
  const [media, setVideo] = useState<MediaFile>();
  const opened = useRef(false);
  const canSchedule = Boolean(billing?.active || billing?.selfHosted);
  const canAttachWithoutReplacing =
    draftMedia.length === 0 || (draftMedia.length === 1 && draftMedia[0]?.url === media?.url);
  const [error, setError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/v1/video/projects/${encodeURIComponent(id)}?revision=${encodeURIComponent(revision ?? "")}`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("Video unavailable");
        const result = await response.json();
        setVideo(result.media);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, [id, revision]);

  useEffect(() => {
    if (!media || !isHydrated || !canSchedule || !canAttachWithoutReplacing || opened.current) return;
    opened.current = true;
    setMedia([media]);
    setPostingMode("schedule");
    router.replace("/schedule");
  }, [canAttachWithoutReplacing, canSchedule, isHydrated, media, router, setMedia, setPostingMode]);

  return (
    <section className="space-y-4 rounded-xl border bg-card p-5" aria-labelledby="photo-video-import">
      <h2 id="photo-video-import" className="font-semibold">
        {copy("Use your video in SimplePost")}
      </h2>
      {error ? (
        <p role="alert">{copy("This video is no longer available.")}</p>
      ) : media && !(canSchedule && canAttachWithoutReplacing) ? (
        <>
          <video className="max-h-64 max-w-full rounded-lg" controls playsInline src={media.url} />
          <div className="flex flex-wrap gap-2">
            {canSchedule ? (
              <Button
                type="button"
                disabled={!isHydrated}
                onClick={() => {
                  setMedia([media]);
                  setPostingMode("schedule");
                  router.replace("/schedule");
                }}>
                {draftMedia.length > 0
                  ? copy("Replace attachments and open composer")
                  : copy("Open composer with video")}
              </Button>
            ) : (
              <Button asChild>
                <Link href="/billing/plans">{copy("Choose a plan to publish")}</Link>
              </Button>
            )}
            <Button asChild variant="outline">
              <a href={media.url} download="photo-video.mp4">
                {copy("Download MP4")}
              </a>
            </Button>
          </div>
        </>
      ) : (
        <p role="status">{copy("Loading…")}</p>
      )}
    </section>
  );
}
