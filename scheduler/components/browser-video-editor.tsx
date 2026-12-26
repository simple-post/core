"use client";

import { useEffect, useImperativeHandle, useMemo, useState, type Ref } from "react";

import {
  VideoEditor,
  renderInBrowser,
  type EditorAsset,
  type RenderVideo,
  type VideoHost,
  type VideoEditorProps,
} from "@simple-post/video-editor";
import "@simple-post/video-editor/style.css";
import "./browser-video-editor.css";

import type { VoiceoverAccess } from "@/lib/photo-video/voiceover";

import { videoEndpoint } from "./video-depth-preview";

/** The web view has no place for downloads and the app returns the video to its draft. */
export const embeddedEditor =
  "top-0 left-0 h-dvh w-screen max-w-none translate-x-0 translate-y-0 rounded-none border-0 sm:max-w-none [&_a[download]]:hidden";

/** Focuses the dialog. By default the project name gets the focus, and a phone shows its text as selected. */
export function focusEditor(event: Event) {
  event.preventDefault();
  (event.currentTarget as HTMLElement).focus();
}

export function SimplePostVideoEditor(props: VideoEditorProps) {
  return (
    <div className="post-video-editor">
      <VideoEditor theme="simple-post" {...props} />
    </div>
  );
}

export function BrowserVideoEditor({
  value,
  assets,
  onChange,
  renderRef,
  playbackUrl,
  host,
  ...props
}: Omit<VideoEditorProps, "renderMode"> & {
  renderRef?: Ref<RenderVideo>;
  playbackUrl?: (file: Blob, signal: AbortSignal) => Promise<string>;
}) {
  const [audio, setAudio] = useState<Record<string, EditorAsset>>({});
  const [narrationLimit, setNarrationLimit] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void fetch(videoEndpoint("voiceover"), { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const access: VoiceoverAccess = await response.json();
        if (!controller.signal.aborted) setNarrationLimit(access.monthlyMinutes);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  const audioUrls = useMemo(() => new Set<string>(), []);
  const sources = useMemo(() => ({ ...assets, ...audio }), [assets, audio]);
  const browserHost = useMemo<VideoHost>(() => {
    function addAudio(file: Blob, name: string) {
      const id = "audio-" + crypto.randomUUID();
      const url = URL.createObjectURL(file);
      const asset = { id, name, url, file };
      audioUrls.add(url);
      setAudio((current) => ({ ...current, [id]: asset }));
      return asset;
    }

    return {
      ...host,
      async uploadAudio(file) {
        return addAudio(file, file.name);
      },
      ...(narrationLimit > 0 && {
        async narrate(speech) {
          const response = await fetch(videoEndpoint("voiceover"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(speech),
          });
          if (!response.ok) {
            const problem = await response.json().catch(() => null);
            throw new Error(problem?.error || "Could not generate the voiceover.");
          }
          return addAudio(await response.blob(), "AI voiceover");
        },
      }),
    };
  }, [host, audioUrls, narrationLimit]);

  // The host renderer hook lets the embedded editor choose a compatible playback URL.
  // Both preview and export still run in this browser.
  const render = useMemo<RenderVideo>(
    () => async (project, profile, signal, progress) => {
      const video = await renderInBrowser(project, profile, signal, progress, sources, host.prepareDepth);
      if (!playbackUrl) return video;
      try {
        signal.throwIfAborted();
        const url = await playbackUrl(video.file, signal);
        signal.throwIfAborted();
        return { ...video, url, dispose: undefined };
      } finally {
        video.dispose();
      }
    },
    [playbackUrl, sources, host.prepareDepth],
  );
  const editorHost = useMemo(
    () => (playbackUrl ? { ...browserHost, render } : browserHost),
    [browserHost, playbackUrl, render],
  );
  useImperativeHandle(renderRef, () => render, [render]);

  useEffect(() => {
    return () => {
      for (const url of audioUrls) URL.revokeObjectURL(url);
      audioUrls.clear();
    };
  }, [audioUrls]);

  return (
    <SimplePostVideoEditor
      {...props}
      host={editorHost}
      narrationLimit={narrationLimit || undefined}
      renderMode={playbackUrl ? "backend" : "browser"}
      value={value}
      assets={sources}
      onChange={onChange}
    />
  );
}
