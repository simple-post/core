import { useEffect, useMemo, useRef, useState } from "react";

import { type App } from "@modelcontextprotocol/ext-apps";
import { createShot, FPS, totalFrames, type VideoProject } from "@simple-post/video-core";
import {
  VideoEditor,
  VideoPlayer,
  type EditorAsset,
  type VideoHost,
  type VideoResult,
} from "@simple-post/video-editor";
import "@simple-post/video-editor/style.css";

import type { EditorContent } from "./types";

export function PostVideoEditor({
  app,
  photos,
  sessionId,
  webUrl,
  onSave,
  onClose,
}: {
  app: App;
  photos: EditorContent["media"];
  sessionId: string;
  webUrl: string;
  onSave: (video: EditorContent["media"][number]) => void;
  onClose: () => void;
}) {
  const [cut, setCut] = useState<VideoProject>(() => ({
    schemaVersion: 1,
    name: "Photo video",
    aspectRatio: "9:16",
    shots: photos.map((_, index) => ({
      ...createShot(`shot-${index}`, `photo-${index}`),
      direction: "still",
      zoom: { direction: "in", amount: 0.1 },
      caption: "",
    })),
  }));
  const [video, setVideo] = useState<VideoResult>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const urls = useRef(new Set<string>());
  useEffect(() => {
    const current = urls.current;
    return () => {
      for (const url of current) URL.revokeObjectURL(url);
      current.clear();
    };
  }, []);
  const assets = useMemo(
    () =>
      Object.fromEntries(
        photos.map((photo, index) => [
          `photo-${index}`,
          {
            id: `photo-${index}`,
            url: photo.url,
            name: photo.filename,
            thumbnailUrl: photo.thumbnailUrl ?? undefined,
          } satisfies EditorAsset,
        ]),
      ),
    [photos],
  );

  const host = useMemo<VideoHost>(
    () => ({
      async prepareDepth(assetId, signal, progress) {
        progress("Estimating depth");
        const result = await app.callServerTool({
          name: "prepare_post_video_depth",
          arguments: { url: assets[assetId].url },
        });
        signal.throwIfAborted();
        const depth = result._meta?.depthPng;
        if (result.isError || typeof depth !== "string")
          throw new Error(result.content?.[0]?.type === "text" ? result.content[0].text : "Could not prepare depth.");
        const bytes = Uint8Array.from(atob(depth), (char) => char.codePointAt(0) ?? 0);
        const url = URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
        urls.current.add(url);
        return url;
      },
    }),
    [app, assets],
  );

  async function save() {
    if (!video?.file || saving) return;
    try {
      setError("");
      setSaving(true);
      const filename = "photo-video.mp4";
      const result = await app.callServerTool({
        name: "prepare_post_video_upload",
        arguments: { sessionId, size: video.file.size },
      });
      const { uploadUrl, publicUrl } = result._meta ?? {};
      if (result.isError || typeof uploadUrl !== "string" || typeof publicUrl !== "string")
        throw new Error("The video upload could not be prepared.");
      const response = await fetch(uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": "video/mp4" },
        body: video.file,
      });
      if (!response.ok) throw new Error("Video upload failed. Try again or open the editor in your browser.");
      onSave({
        id: crypto.randomUUID(),
        type: "video",
        url: publicUrl,
        filename,
        size: video.file.size,
        contentType: "video/mp4",
        durationSec: totalFrames(cut) / FPS,
      });
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : "Could not save this video.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section>
      <p className="flex flex-wrap gap-3">
        <button type="button" disabled={saving} onClick={onClose}>
          Back to draft
        </button>
        <button type="button" onClick={() => void app.openLink({ url: webUrl })}>
          Open draft in browser
        </button>
      </p>
      {typeof VideoEncoder === "undefined" ? (
        <p role="status">Video encoding is unavailable in this chat. Open the draft in your browser to continue.</p>
      ) : (
        <>
          <VideoEditor
            theme="simple-post"
            renderMode="browser"
            value={cut}
            assets={assets}
            host={host}
            onChange={(next) => {
              setCut(next);
              setVideo(undefined);
            }}
            onExport={setVideo}
          />
          {video && (
            <div className="mx-auto max-w-60 [&_video]:w-full">
              <VideoPlayer video={video} />
              <button type="button" disabled={saving} onClick={() => void save()}>
                {saving ? "Uploading video…" : "Use video in draft"}
              </button>
            </div>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
