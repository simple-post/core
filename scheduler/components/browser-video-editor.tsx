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
  host,
  ...props
}: Omit<VideoEditorProps, "renderMode"> & { renderRef?: Ref<RenderVideo> }) {
  const [audio, setAudio] = useState<Record<string, EditorAsset>>({});
  const [narrationLimit, setNarrationLimit] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/v1/video/voiceover", { signal: controller.signal })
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
      const asset = { id, name, url };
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
          const response = await fetch("/api/v1/video/voiceover", {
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

  useImperativeHandle(
    renderRef,
    () => (project, profile, signal, progress) =>
      renderInBrowser(project, profile, signal, progress, sources, host.prepareDepth),
    [sources, host.prepareDepth],
  );

  useEffect(() => {
    return () => {
      for (const url of audioUrls) URL.revokeObjectURL(url);
      audioUrls.clear();
    };
  }, [audioUrls]);

  return (
    <SimplePostVideoEditor
      {...props}
      host={browserHost}
      narrationLimit={narrationLimit || undefined}
      renderMode="browser"
      value={value}
      assets={sources}
      onChange={onChange}
    />
  );
}
