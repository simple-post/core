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
import { Film, LoaderCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { MediaFile } from "@/types";

import { BrowserVideoEditor } from "./browser-video-editor";
import { uploadViaServer } from "./media-upload";

const localPhotoTypes = new Set(["image/jpeg", "image/png", "image/webp", "image/avif"]);

function createProject(photos: MediaFile[], name: string): VideoProject {
  return {
    schemaVersion: 1,
    name,
    aspectRatio: "9:16",
    shots: photos.map((_, index) => createShot(`shot-${index}`, `photo-${index}`)),
  };
}

export function ComposerVideo({
  media,
  onMediaChange,
  storeFile,
  onUploadingChange,
  onScheduleVideo,
  onCloseStandalone,
}: {
  media: MediaFile[];
  onMediaChange: (media: MediaFile[]) => void;
  storeFile?: (file: File) => Promise<MediaFile>;
  onUploadingChange?: (busy: boolean) => void;
  onScheduleVideo?: () => void;
  onCloseStandalone?: () => void;
}) {
  const { copy } = useUiCopy();
  const standalone = !!onCloseStandalone;
  const [photos, setPhotos] = useState<MediaFile[] | undefined>(() => (standalone ? [] : undefined));
  const [project, setProject] = useState<VideoProject | undefined>(() =>
    standalone ? createProject([], copy("Photo video")) : undefined,
  );
  const [localAssets, setLocalAssets] = useState<Record<string, EditorAsset>>({});
  const localUrls = useMemo(() => new Set<string>(), []);
  const [exported, setExported] = useState<{ video: VideoResult; project: VideoProject }>();
  const [error, setError] = useState("");
  const [phase, setPhase] = useState<"rendering" | "saving">();
  const [progress, setProgress] = useState("");
  const render = useRef<RenderVideo>(null);
  const controller = useRef<AbortController>(null);
  const action = useRef(false);

  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    return () => {
      for (const url of localUrls) URL.revokeObjectURL(url);
      localUrls.clear();
    };
  }, [localUrls]);
  const latestMedia = useRef(media);
  latestMedia.current = media;

  const { assets, depthUrls } = useMemo(
    () => ({
      depthUrls: new Map<string, string>(),
      assets: Object.fromEntries(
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
    }),
    [photos],
  );
  const photoAssets = useMemo(() => ({ ...assets, ...localAssets }), [assets, localAssets]);
  const latestAssets = useRef(photoAssets);
  latestAssets.current = photoAssets;

  useEffect(() => {
    return () => {
      for (const url of depthUrls.values()) URL.revokeObjectURL(url);
      depthUrls.clear();
    };
  }, [depthUrls]);

  const host = useMemo<VideoHost>(
    () => ({
      ...(standalone && {
        async upload(file: File) {
          if (!localPhotoTypes.has(file.type)) throw new Error(copy("Unsupported file type"));
          if (file.size > 16 * 1024 * 1024)
            throw new Error(
              copy("{{filename}} is too large. Maximum size is {{size, number}} MiB.", {
                filename: file.name,
                size: 16,
              }),
            );
          const id = "photo-" + crypto.randomUUID();
          const url = URL.createObjectURL(file);
          const asset = { id, url, name: file.name };
          localUrls.add(url);
          setLocalAssets((current) => ({ ...current, [id]: asset }));
          return asset;
        },
      }),
      async prepareDepth(assetId, signal, progress) {
        signal.throwIfAborted();
        const cached = depthUrls.get(assetId);
        if (cached) return cached;
        progress(copy("Preparing depth map"));
        const source = await fetch(latestAssets.current[assetId].url, { signal });
        if (!source.ok) throw new Error(copy("Could not read the selected photo."));
        const photo = await source.blob();
        let depth = await fetch("/api/v1/video/depth", { method: "POST", body: photo, signal });
        for (let retry = 0; depth.status === 429 && retry < 10; retry += 1) {
          await depth.body?.cancel();
          await new Promise((resolve) => setTimeout(resolve, 1000));
          depth = await fetch("/api/v1/video/depth", { method: "POST", body: photo, signal });
        }
        if (!depth.ok) {
          const problem = await depth.json().catch(() => null);
          throw new Error(problem?.error || copy("Could not prepare the depth map."));
        }
        const png = await depth.blob();
        signal.throwIfAborted();
        const prepared = depthUrls.get(assetId);
        if (prepared) return prepared;
        const url = URL.createObjectURL(png);
        depthUrls.set(assetId, url);
        return url;
      },
    }),
    [copy, depthUrls, localUrls, standalone],
  );

  function close() {
    setPhotos(undefined);
    onCloseStandalone?.();
  }

  function open() {
    setPhotos(media);
    setExported(undefined);
    setError("");
    setProject(createProject(media, copy("Photo video")));
  }

  async function save(schedule: boolean) {
    if (!photos || !project || action.current) return;
    const attachments = JSON.stringify(latestMedia.current);
    if (!standalone && JSON.stringify(photos) !== attachments) {
      setError(copy("The draft attachments changed. Reopen the video editor and try again."));
      return;
    }
    action.current = true;
    onUploadingChange?.(true);
    setError("");
    let generated: VideoResult | undefined;
    try {
      const current = exported?.project ?? project;
      let blob = exported?.video.file;
      if (!blob && schedule && render.current) {
        controller.current = new AbortController();
        setPhase("rendering");
        generated = await render.current(current, "export", controller.current.signal, setProgress);
        controller.current.signal.throwIfAborted();
        controller.current = null;
        blob = generated.file;
      }
      if (!blob) throw new Error(copy("Could not save the video."));
      setPhase("saving");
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
      if (attachments !== JSON.stringify(latestMedia.current))
        throw new Error(copy("The draft attachments changed while the video was saving."));
      onMediaChange([{ ...attachment, durationSec: totalFrames(current) / FPS }]);
      close();
      if (schedule) onScheduleVideo?.();
    } catch (error_) {
      if (!controller.current?.signal.aborted)
        setError(error_ instanceof Error ? error_.message : copy("Could not save the video."));
    } finally {
      generated?.dispose?.();
      controller.current = null;
      action.current = false;
      setProgress("");
      setPhase(undefined);
      onUploadingChange?.(false);
    }
  }

  const valid = media.length >= 2 && media.length <= MAX_SHOTS && media.every((item) => item.type === "image");
  if (!valid && !photos) return null;
  return (
    <>
      {valid && !standalone && (
        <Button type="button" variant="outline" size="sm" onClick={open}>
          <Film />
          {copy("Create video")}
        </Button>
      )}
      <Dialog
        open={!!photos}
        onOpenChange={(next) => {
          if (!next && !phase) close();
        }}>
        <DialogContent
          aria-describedby={undefined}
          className="flex h-[min(94dvh,960px)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(96vw,1120px)]"
          showCloseButton={!phase}>
          <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-b px-3 py-1.5 pe-11">
            <DialogTitle className="text-sm">{copy("Photo video")}</DialogTitle>
            {onScheduleVideo && (
              <Button
                type="button"
                className="ms-auto"
                size="sm"
                disabled={!!phase || !project?.shots.length}
                onClick={() => void save(true)}>
                {standalone && media.length > 0 ? copy("Replace attachments and open composer") : copy("Schedule")}
              </Button>
            )}
            {exported && !standalone && (
              <Button type="button" size="sm" disabled={!!phase} onClick={() => void save(false)}>
                {copy("Use video in draft")}
              </Button>
            )}
          </div>
          {error && (
            <p role="alert" className="px-3 py-2 text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="post-video-composer-editor flex min-h-0 flex-1 flex-col overflow-y-auto" inert={!!phase}>
            {project && photos && (
              <BrowserVideoEditor
                theme="simple-post"
                renderRef={render}
                value={project}
                assets={photoAssets}
                host={host}
                onChange={(updated) => {
                  setProject(updated);
                  setExported(undefined);
                }}
                onExport={(video, cut) => setExported({ video, project: cut })}
              />
            )}
            {exported && (
              <details className="shrink-0 border-t px-3 py-2 text-sm">
                <summary className="cursor-pointer">{copy("Video preview")}</summary>
                <div className="mt-2 flex justify-center [&_video]:max-h-52 [&_video]:max-w-full">
                  <VideoPlayer video={exported.video} />
                </div>
              </details>
            )}
          </div>
          <Dialog open={!!phase}>
            <DialogContent
              overlayClassName="z-[60]"
              className="z-[60] sm:max-w-sm"
              showCloseButton={false}
              onEscapeKeyDown={(event) => {
                event.preventDefault();
                if (phase === "rendering") controller.current?.abort();
              }}
              onPointerDownOutside={(event) => event.preventDefault()}>
              <DialogTitle className="flex items-center gap-2">
                <LoaderCircle className="size-5 shrink-0 motion-safe:animate-spin" aria-hidden="true" />
                {copy("Saving video…")}
              </DialogTitle>
              {phase === "rendering" ? (
                <>
                  <DialogDescription role="status" aria-atomic="true">
                    {progress || copy("Preparing depth map")}
                  </DialogDescription>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="justify-self-end"
                    onClick={() => controller.current?.abort()}>
                    {copy("Cancel")}
                  </Button>
                </>
              ) : (
                <DialogDescription className="sr-only">{copy("Saving video…")}</DialogDescription>
              )}
            </DialogContent>
          </Dialog>
        </DialogContent>
      </Dialog>
    </>
  );
}
