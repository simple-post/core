"use client";

import { lazy, Suspense, useEffect, useRef, useState } from "react";

import { useRouter, useSearchParams } from "next/navigation";

import { useComposerUploads } from "@/components/workspaces/uploads";
import { appVideoHost, type AppVideoRequest } from "@/lib/photo-video/app-bridge";
import type { MediaFile } from "@/types";

const ComposerVideo = lazy(() => import("@/components/create-video").then((m) => ({ default: m.ComposerVideo })));
const SeriesVideo = lazy(() => import("@/components/media-library/series-video"));

/**
 * The video editors without the dashboard around them. The mobile apps show this page
 * in a web view, pass photos in and take the finished attachment or the edited rows back.
 */
export function AppVideoEditor() {
  const router = useRouter();
  const workspaceId = useSearchParams().get("workspace");
  const uploads = useComposerUploads(workspaceId);
  const [request, open] = useState<AppVideoRequest>();
  const result = useRef<{ media: MediaFile[]; schedule: boolean }>(undefined);

  useEffect(() => {
    const host = appVideoHost();
    if (!host) {
      router.replace("/schedule?createVideo=1");
      return;
    }
    const stop = host.receive(open);
    host.send({ type: "ready" });
    return stop;
  }, [router]);

  if (!request) return null;
  if (request.kind === "series")
    return (
      <Suspense>
        <SeriesVideo
          embedded
          workspaceId={workspaceId}
          rows={request.rows}
          index={request.index}
          items={request.items}
          close={() => appVideoHost()?.send({ type: "close" })}
          save={async (rows) => appVideoHost()?.send({ type: "series", rows })}
        />
      </Suspense>
    );
  return (
    <Suspense>
      <ComposerVideo
        embedded
        media={request.media}
        storeFile={uploads?.storeFile}
        onMediaChange={(media) => {
          result.current = { media, schedule: false };
        }}
        onScheduleVideo={() => {
          if (result.current) result.current.schedule = true;
        }}
        onClose={() => {
          // Attaching a video closes the editor before it reports the schedule choice.
          queueMicrotask(() =>
            appVideoHost()?.send(result.current ? { type: "post", ...result.current } : { type: "close" }),
          );
        }}
      />
    </Suspense>
  );
}
