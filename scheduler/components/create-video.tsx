"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { createShot, FPS, MAX_SHOTS, totalFrames, type VideoProject } from "@simple-post/video-core";
import {
  VideoPlayer,
  type EditorAsset,
  type RenderVideo,
  type VideoHost,
  type VideoResult,
} from "@simple-post/video-editor";
import { Film } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { MediaFile } from "@/types";

import { BrowserVideoEditor } from "./browser-video-editor";
import { uploadViaServer } from "./media-upload";

export function ComposerVideo({
  media,
  onMediaChange,
  storeFile,
  onUploadingChange,
  onScheduleVideo,
}: {
  media: MediaFile[];
  onMediaChange: (media: MediaFile[]) => void;
  storeFile?: (file: File) => Promise<MediaFile>;
  onUploadingChange?: (busy: boolean) => void;
  onScheduleVideo?: () => void;
}) {
  const { copy } = useUiCopy();
  const [photos, setPhotos] = useState<MediaFile[]>();
  const [project, setProject] = useState<VideoProject>();
  const [exported, setExported] = useState<{ video: VideoResult; project: VideoProject }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [rendering, setRendering] = useState(false);
  const [progress, setProgress] = useState("");
  const render = useRef<RenderVideo>(null);
  const controller = useRef<AbortController>(null);
  const action = useRef(false);

  useEffect(() => () => controller.current?.abort(), []);
  const depthUrls = useRef(new Set<string>());
  const latestMedia = useRef(media);
  latestMedia.current = media;

  useEffect(() => {
    const urls = depthUrls.current;
    return () => {
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, [photos]);

  const assets = useMemo(
    () =>
      Object.fromEntries(
        (photos ?? []).map((photo, index) => [
          `photo-${index}`,
          {
            id: `photo-${index}`,
            url: photo.url,
            name: photo.filename,
            thumbnailUrl: photo.thumbnailUrl,
          } satisfies EditorAsset,
        ]),
      ),
    [photos],
  );

  const host = useMemo<VideoHost>(
    () => ({
      async prepareDepth(assetId, signal, progress) {
        progress(copy("Preparing depth map"));
        const source = await fetch(assets[assetId].url, { signal });
        if (!source.ok) throw new Error(copy("Could not read the selected photo."));
        const photo = await source.blob();
        const depth = await fetch("/api/v1/video/depth", { method: "POST", body: photo, signal });
        if (!depth.ok) {
          const problem = await depth.json().catch(() => null);
          throw new Error(problem?.error || copy("Could not prepare the depth map."));
        }
        const png = await depth.blob();
        signal.throwIfAborted();
        const url = URL.createObjectURL(png);
        depthUrls.current.add(url);
        return url;
      },
    }),
    [assets, copy],
  );

  function open() {
    setPhotos(media);
    setExported(undefined);
    setError("");
    setProject({
      schemaVersion: 1,
      name: copy("Photo video"),
      aspectRatio: "9:16",
      shots: media.map((_, index) => ({
        ...createShot(`shot-${index}`, `photo-${index}`),
        direction: "still",
        zoom: { direction: "in", amount: 0.1 },
      })),
    });
  }

  async function save(schedule: boolean) {
    if (!photos || !project || action.current) return;
    if (JSON.stringify(photos) !== JSON.stringify(latestMedia.current)) {
      setError(copy("The draft attachments changed. Reopen the video editor and try again."));
      return;
    }
    action.current = true;
    setBusy(true);
    onUploadingChange?.(true);
    setError("");
    let generated: VideoResult | undefined;
    try {
      const current = exported?.project ?? project;
      let blob = exported?.video.file;
      if (!blob && schedule && render.current) {
        controller.current = new AbortController();
        setRendering(true);
        generated = await render.current(current, "export", controller.current.signal, setProgress);
        controller.current = null;
        setRendering(false);
        blob = generated.file;
      }
      if (!blob) throw new Error(copy("Could not save the video."));
      const filename =
        (current.name
          .trim()
          .replaceAll(/[^\p{L}\p{N} _-]/gu, "")
          .slice(0, 100) || "video") + ".mp4";
      const file = new File([blob], filename, { type: "video/mp4" });
      let attachment;
      if (storeFile) attachment = await storeFile(file);
      else {
        const uploaded = await uploadViaServer(file, filename, copy);
        attachment = {
          id: crypto.randomUUID(),
          ...uploaded,
          type: "video" as const,
          filename,
          size: file.size,
          contentType: file.type,
        };
      }
      if (JSON.stringify(photos) !== JSON.stringify(latestMedia.current))
        throw new Error(copy("The draft attachments changed while the video was saving."));
      onMediaChange([{ ...attachment, durationSec: totalFrames(current) / FPS }]);
      setPhotos(undefined);
      if (schedule) onScheduleVideo?.();
    } catch (error_) {
      if (!controller.current?.signal.aborted)
        setError(error_ instanceof Error ? error_.message : copy("Could not save the video."));
    } finally {
      generated?.dispose?.();
      controller.current = null;
      action.current = false;
      setProgress("");
      setRendering(false);
      setBusy(false);
      onUploadingChange?.(false);
    }
  }

  const valid = media.length >= 2 && media.length <= MAX_SHOTS && media.every((item) => item.type === "image");
  if (!valid && !photos) return null;
  return (
    <>
      {valid && (
        <Button type="button" variant="outline" size="sm" onClick={open}>
          <Film />
          {copy("Create video")}
        </Button>
      )}
      <Dialog
        open={!!photos}
        onOpenChange={(next) => {
          if (!next && !busy) setPhotos(undefined);
        }}>
        <DialogContent
          aria-describedby={undefined}
          className="flex max-h-[94dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(96vw,1120px)]"
          showCloseButton={!busy}>
          <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-b px-3 py-1.5 pe-11">
            <DialogTitle className="text-sm">{copy("Photo video")}</DialogTitle>
            {onScheduleVideo && (
              <div className="ms-auto flex items-center gap-2">
                {rendering && (
                  <Button type="button" variant="ghost" size="sm" onClick={() => controller.current?.abort()}>
                    {copy("Cancel")}
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  disabled={busy || !project?.shots.length}
                  onClick={() => void save(true)}>
                  {busy ? copy("Saving video…") : copy("Schedule")}
                </Button>
              </div>
            )}
            {exported && (
              <Button type="button" size="sm" disabled={busy} onClick={() => void save(false)}>
                {busy ? copy("Saving video…") : copy("Use video in draft")}
              </Button>
            )}
          </div>
          {progress && (
            <p role="status" className="px-3 py-2 text-sm">
              {progress}
            </p>
          )}
          {error && (
            <p role="alert" className="px-3 py-2 text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="min-h-0 overflow-y-auto" inert={busy}>
            {project && photos && (
              <BrowserVideoEditor
                theme="simple-post"
                renderRef={render}
                value={project}
                assets={assets}
                host={host}
                onChange={(updated) => {
                  setProject(updated);
                  setExported(undefined);
                }}
                onExport={(video, cut) => setExported({ video, project: cut })}
              />
            )}
            {exported && (
              <details className="border-t px-3 py-2 text-sm">
                <summary className="cursor-pointer">{copy("Video preview")}</summary>
                <div className="mt-2 flex justify-center [&_video]:max-h-52 [&_video]:max-w-full">
                  <VideoPlayer video={exported.video} />
                </div>
              </details>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
