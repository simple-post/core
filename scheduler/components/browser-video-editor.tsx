"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { VideoEditor, type EditorAsset, type VideoEditorProps } from "@simple-post/video-editor";
import "@simple-post/video-editor/style.css";
import "./browser-video-editor.css";

const tracks = [
  ["music", "Music"],
  ["voiceover", "Voiceover"],
] as const;

export function BrowserVideoEditor({ value, assets, onChange, ...props }: Omit<VideoEditorProps, "renderMode">) {
  const [audio, setAudio] = useState<Record<string, EditorAsset>>({});
  const audioUrls = useRef(new Set<string>());
  const sources = useMemo(() => ({ ...assets, ...audio }), [assets, audio]);

  useEffect(() => {
    const urls = audioUrls.current;
    return () => {
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);

  function addAudio(kind: (typeof tracks)[number][0], file: File) {
    const id = "audio-" + crypto.randomUUID();
    const url = URL.createObjectURL(file);
    audioUrls.current.add(url);
    setAudio((current) => ({ ...current, [id]: { id, name: file.name, url } }));
    onChange({
      ...value,
      [kind]: { assetId: id, startSeconds: 0, gainDb: kind === "music" ? -10 : 0 },
    });
  }

  return (
    <div className="post-video-editor">
      <details className="border-b px-3 py-1.5 text-xs">
        <summary className="cursor-pointer">Add music or voiceover</summary>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          {tracks.map(([kind, label]) => (
            <label key={kind} className="grid min-w-0 gap-1">
              {label}
              <input
                type="file"
                accept="audio/*,.wav,.mp3,.m4a"
                onChange={(event) => {
                  const input = event.currentTarget;
                  const file = input.files?.[0];
                  if (file) addAudio(kind, file);
                  input.value = "";
                }}
              />
            </label>
          ))}
        </div>
      </details>
      <VideoEditor {...props} renderMode="browser" value={value} assets={sources} onChange={onChange} />
    </div>
  );
}
