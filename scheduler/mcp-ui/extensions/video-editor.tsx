import { useEffect, useMemo, useState } from "react";

import { type App } from "@modelcontextprotocol/ext-apps";
import { createShot, FPS, totalFrames, type VideoProject } from "@simple-post/video-core";
import { VideoPlayer, type EditorAsset, type VideoHost, type VideoResult } from "@simple-post/video-editor";

import { BrowserVideoEditor } from "../../components/browser-video-editor";
import { Button } from "../../components/ui/button";

import { downloadPreviewAsset, draftTextures, inlineMediaUrl } from "./preview-asset";

import type { EditorContent } from "./types";

export function PostVideoEditor({
  app,
  photos,
  sessionId,
  webUrl,
  prepareUpload,
  onSave,
  onClose,
}: {
  app: App;
  photos: EditorContent["media"];
  sessionId: string;
  webUrl: string;
  prepareUpload: () => Promise<string | undefined>;
  onSave: (video: EditorContent["media"][number]) => void;
  onClose: () => void;
}) {
  const [cut, setCut] = useState<VideoProject>(() => ({
    schemaVersion: 1,
    name: "Photo video",
    aspectRatio: "9:16",
    shots: photos.map((_, index) => createShot(`shot-${index}`, `photo-${index}`)),
  }));
  const [video, setVideo] = useState<VideoResult>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const [sources, setSources] = useState<Record<string, string>>({});
  const [failed, setFailed] = useState(false);
  // Keep the transfer alive when the parent rebuilds equivalent media during autosave.
  const photoUrls = JSON.stringify(photos.map((photo) => photo.url));
  const texture = useMemo(() => draftTextures(app, sessionId), [app, sessionId]);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setFailed(false);
    const urls: string[] = JSON.parse(photoUrls);
    void Promise.all(
      [...new Set(urls)].map(async (url) => {
        // Preserve the direct path for hosts with anonymous image access.
        const image = new Image();
        image.crossOrigin = "anonymous";
        image.src = url;
        try {
          await image.decode();
          return [url, url] as const;
        } catch {
          signal.throwIfAborted();
        }
        const source = await texture(url, "photo", signal);
        if (source) return [url, source] as const;
        const media = await downloadPreviewAsset(app, { sessionId }, { url }, signal);
        return [url, media.url] as const;
      }),
    ).then(
      (entries) => {
        if (!signal.aborted) setSources(Object.fromEntries(entries));
      },
      () => {
        if (signal.aborted) return;
        controller.abort();
        if (attempt === 0) retry(1);
        else setFailed(true);
      },
    );
    return () => controller.abort();
  }, [app, attempt, photoUrls, sessionId, texture]);

  const assets = useMemo(
    () =>
      Object.fromEntries(
        photos.map((photo, index) => [
          `photo-${index}`,
          {
            id: `photo-${index}`,
            url: sources[photo.url],
            name: photo.filename,
            thumbnailUrl: photo.thumbnailUrl ?? undefined,
          } satisfies EditorAsset,
        ]),
      ),
    [photos, sources],
  );

  const originalUrls = useMemo(() => new Map(photos.map((photo, index) => [`photo-${index}`, photo.url])), [photos]);
  const host = useMemo<VideoHost>(
    () => ({
      async prepareDepth(assetId, signal, progress) {
        progress("Estimating depth");
        const url = originalUrls.get(assetId);
        if (!url) throw new Error("Could not read the selected photo.");
        const source = await texture(url, "depth", signal);
        if (source) return source;
        const result = await app.callServerTool({
          name: "prepare_post_video_depth",
          arguments: { url },
        });
        signal.throwIfAborted();
        const depth = result._meta?.depthPng;
        if (result.isError || typeof depth !== "string")
          throw new Error(result.content?.[0]?.type === "text" ? result.content[0].text : "Could not prepare depth.");
        return `data:image/png;base64,${depth}`;
      },
    }),
    [app, originalUrls, texture],
  );

  async function save() {
    if (!video?.file || saving) return;
    try {
      setError("");
      setSaving(true);
      const filename = "photo-video.mp4";
      const durationSec = totalFrames(cut) / FPS;
      const destination = await prepareUpload();
      let publicUrl: string;
      if (destination) {
        const response = await fetch(destination, {
          method: "POST",
          headers: { "Content-Type": "video/mp4" },
          credentials: "omit",
          redirect: "error",
          body: video.file,
        });
        if (!response.ok) throw new Error("Video upload failed. Try again or open the editor in your browser.");
        const uploaded = await response.json();
        if (typeof uploaded.url !== "string") throw new Error("The video upload could not be prepared.");
        publicUrl = uploaded.url;
      } else {
        const result = await app.callServerTool({
          name: "prepare_post_video_upload",
          arguments: { sessionId, size: video.file.size },
        });
        const upload = result._meta;
        if (result.isError || typeof upload?.uploadUrl !== "string" || typeof upload.publicUrl !== "string")
          throw new Error("The video upload could not be prepared.");
        const response = await fetch(upload.uploadUrl, {
          method: "PUT",
          headers: { "Content-Type": "video/mp4" },
          body: video.file,
        });
        if (!response.ok) throw new Error("Video upload failed. Try again or open the editor in your browser.");
        publicUrl = upload.publicUrl;
      }
      onSave({
        id: crypto.randomUUID(),
        type: "video",
        url: publicUrl,
        filename,
        size: video.file.size,
        contentType: "video/mp4",
        durationSec,
      });
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : "Could not save this video.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="sp-editor" aria-label="Photo video">
      <header className="sticky top-0 z-10 flex flex-wrap items-center gap-1.5 border-b bg-background p-2">
        <Button type="button" variant="outline" size="sm" disabled={saving} onClick={onClose}>
          Back to draft
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => void app.openLink({ url: webUrl })}>
          Open draft in browser
        </Button>
        {video && (
          <Button type="button" size="sm" className="ms-auto" disabled={saving} onClick={() => void save()}>
            {saving ? "Uploading video…" : "Use video in draft"}
          </Button>
        )}
      </header>
      {error && <p role="alert">{error}</p>}
      {typeof VideoEncoder === "undefined" ? (
        <p role="status">Video encoding is unavailable in this chat. Open the draft in your browser to continue.</p>
      ) : failed ? (
        <p role="alert">
          Could not load the draft photos.{" "}
          <Button type="button" onClick={() => retry((n) => n + 1)}>
            Retry preview
          </Button>
        </p>
      ) : photos.some((photo) => !sources[photo.url]) ? (
        <p role="status">Loading draft photos…</p>
      ) : (
        <>
          <BrowserVideoEditor
            playbackUrl={inlineMediaUrl}
            theme="simple-post"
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
            <details className="border-t px-3 py-2 text-sm">
              <summary className="cursor-pointer">Video preview</summary>
              <div className="mt-2 flex justify-center [&_video]:max-h-52 [&_video]:max-w-full">
                <VideoPlayer video={video} />
              </div>
            </details>
          )}
        </>
      )}
    </section>
  );
}
