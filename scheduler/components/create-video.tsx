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
import { cn } from "@/lib/utils";
import type { MediaFile } from "@/types";

import { BrowserVideoEditor, embeddedEditor, focusEditor } from "./browser-video-editor";
import { uploadViaServer } from "./media-upload";
import { depthPreview } from "./video-depth-preview";
import { VideoProgressDialog } from "./video-progress-dialog";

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
  onClose,
  embedded = false,
}: {
  media: MediaFile[];
  onMediaChange: (media: MediaFile[]) => void;
  storeFile?: (file: File) => Promise<MediaFile>;
  onUploadingChange?: (busy: boolean) => void;
  onScheduleVideo?: () => void;
  /** Starts with an open editor instead of the button. */
  onClose?: () => void;
  /** Fills a mobile app's web view and starts with the photos of its draft. */
  embedded?: boolean;
}) {
  const { copy } = useUiCopy();
  const attached = embedded && media.length > 0;
  const standalone = !!onClose && !attached;
  const [photos, setPhotos] = useState<MediaFile[] | undefined>(() => {
    if (attached) return media;
    return standalone ? [] : undefined;
  });
  const [project, setProject] = useState<VideoProject | undefined>(() =>
    onClose ? createProject(attached ? media : [], copy("Photo video")) : undefined,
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
      supportsLama: true,
      prepareDepth: depthPreview((id) => latestAssets.current[id].url, depthUrls, copy),
    }),
    [copy, depthUrls, localUrls, standalone],
  );

  function close() {
    setPhotos(undefined);
    onClose?.();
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
      {valid && !onClose && (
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
          onOpenAutoFocus={embedded ? focusEditor : undefined}
          className={cn(
            "flex h-[min(94dvh,960px)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(96vw,1560px)]",
            embedded && embeddedEditor,
          )}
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
          <VideoProgressDialog
            open={!!phase}
            title={copy("Saving video…")}
            progress={phase === "rendering" ? progress || copy("Preparing depth map") : undefined}
            cancelLabel={copy("Cancel")}
            onCancel={phase === "rendering" ? () => controller.current?.abort() : undefined}
          />
        </DialogContent>
      </Dialog>
    </>
  );
}
