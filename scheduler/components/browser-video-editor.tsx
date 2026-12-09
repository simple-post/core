"use client";

import { useEffect, useImperativeHandle, useMemo, useState, type Ref } from "react";

import {
  VideoEditor,
  renderInBrowser,
  type EditorAsset,
  type RenderVideo,
  type VideoEditorProps,
} from "@simple-post/video-editor";
import "@simple-post/video-editor/style.css";
import "./browser-video-editor.css";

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
  const audioUrls = useMemo(() => new Set<string>(), []);
  const sources = useMemo(() => ({ ...assets, ...audio }), [assets, audio]);
  const browserHost = useMemo(
    () => ({
      ...host,
      async uploadAudio(file: File) {
        const id = "audio-" + crypto.randomUUID();
        const url = URL.createObjectURL(file);
        const asset = { id, name: file.name, url };
        audioUrls.add(url);
        setAudio((current) => ({ ...current, [id]: asset }));
        return asset;
      },
    }),
    [host, audioUrls],
  );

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
      renderMode="browser"
      value={value}
      assets={sources}
      onChange={onChange}
    />
  );
}
