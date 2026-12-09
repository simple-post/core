import { useEffect, useMemo, useRef, useState } from "react";

import { type App } from "@modelcontextprotocol/ext-apps";
import { createEmptyProject, type VideoProject } from "@simple-post/video-core";
import { VideoPlayer, renderInBrowser, type EditorAsset, type VideoHost } from "@simple-post/video-editor";
import { LoaderCircle } from "lucide-react";
import { createRoot } from "react-dom/client";

import { SimplePostVideoEditor } from "../../components/browser-video-editor";
import { Button } from "../../components/ui/button";
import { VideoProgressDialog } from "../../components/video-progress-dialog";
import { useMcpToolData } from "../use-mcp-tool-data";

import { attachSelection, callTool, hostFileUpload } from "./host";

import type { PhotoVideoView } from "../../lib/photo-video/service";
import type { VoiceoverAccess } from "../../lib/photo-video/voiceover";

import "./design-system.css";

type Launch = PhotoVideoView | { kind: "photo_video_start" };

function isPhotoVideo(value: unknown): value is Launch {
  return (
    typeof value === "object" &&
    !!value &&
    (("kind" in value && value.kind === "photo_video_start") ||
      ("project" in value && "revision" in value && "assets" in value))
  );
}

async function uploadMedia(app: App, file: File) {
  const type =
    Object.entries({ mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4" }).find(([extension]) =>
      file.name.toLowerCase().endsWith("." + extension),
    )?.[1] ?? file.type;
  const { uploadUrl, publicUrl } = await callTool<{ uploadUrl: string; publicUrl: string }>(
    app,
    "prepare_photo_video_upload",
    { type, size: file.size },
    "_meta",
  );
  const response = await fetch(uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": type },
    body: file,
  });
  if (!response.ok) throw new Error("Could not upload " + file.name + ".");
  return publicUrl;
}

type PreviewMedia = Pick<EditorAsset, "url" | "file">;

async function inlinePhotoUrl(blob: Blob) {
  // The host can allow data: images while blocking blob: in img-src.
  // Inline photo and depth textures work without expanding the host's CSP.
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => resolve(reader.result as string), { once: true });
    reader.addEventListener("error", () => reject(new Error("Could not read the preview photo.")), { once: true });
    reader.readAsDataURL(blob);
  });
}

async function downloadPreviewAsset(
  app: App,
  videoId: string,
  asset: Pick<EditorAsset, "id" | "url">,
  signal: AbortSignal,
): Promise<PreviewMedia> {
  const chunks: BlobPart[] = [];
  let offset = 0;
  for (;;) {
    signal.throwIfAborted();
    const chunk = await callTool<{ type: string; base64: string; next: number | null }>(
      app,
      "read_photo_video_asset",
      { videoId, assetId: asset.id, offset },
      "_meta",
    );
    signal.throwIfAborted();
    const bytes = Uint8Array.from(atob(chunk.base64), (character) => character.codePointAt(0)!);
    chunks.push(bytes);
    if (chunk.next === null) {
      const file = new Blob(chunks, { type: chunk.type });
      if (chunk.type.startsWith("image/")) return { url: await inlinePhotoUrl(file) };
      // The audio element can play the managed HTTPS source. The mixer uses
      // the authenticated bytes directly, so it does not depend on frame CORS.
      return { url: asset.url, file };
    }
    if (chunk.next !== offset + bytes.length || bytes.length === 0 || chunk.next >= 8 * 1024 * 1024) {
      throw new Error("Could not load preview media.");
    }
    offset = chunk.next;
  }
}

function PhotoVideoStart({ app, onOpen }: { app: App; onOpen: (video: PhotoVideoView) => void }) {
  const [project, setProject] = useState(createEmptyProject);
  const host: VideoHost = {
    async importPhotos(files) {
      if (files.length < 2) throw new Error("Choose at least two photos to start a video.");
      const uploadToHost = hostFileUpload();
      const photos = uploadToHost
        ? { files: await Promise.all(files.map((file) => uploadToHost(file))) }
        : { photoUrls: await Promise.all(files.map((file) => uploadMedia(app, file))) };
      const video = await callTool<PhotoVideoView>(app, "create_photo_video", {
        requestKey: crypto.randomUUID(),
        settings: { title: project.name, aspectRatio: project.aspectRatio },
        ...photos,
      });
      onOpen(video);
      return video.project;
    },
  };
  return <SimplePostVideoEditor renderMode="backend" value={project} assets={{}} host={host} onChange={setProject} />;
}

function delay(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, 2500);
    signal.addEventListener("abort", abort, { once: true });
  });
}

function PhotoVideoEditor({ app, initial }: { app: App; initial: PhotoVideoView }) {
  const [stored, setStored] = useState(initial);
  const [manual, setManual] = useState<{ project: VideoProject; revision: number }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const refreshing = useRef(false);
  const depths = useMemo(() => new Map<string, Promise<string>>(), []);
  const [audioUploads, setAudioUploads] = useState<Record<string, EditorAsset>>({});
  const [previewMedia, setPreviewMedia] = useState<Record<string, PreviewMedia>>({});
  const [previewFailures, setPreviewFailures] = useState<Set<string>>(new Set());
  const [previewAttempt, retryPreview] = useState(0);
  const [narrationLimit, setNarrationLimit] = useState(0);
  const previews = useMemo(() => new Map<string, Promise<PreviewMedia>>(), []);
  const previewAbort = useRef<AbortController | null>(null);
  const scheduleAbort = useRef<AbortController | null>(null);
  const [scheduleProgress, setScheduleProgress] = useState<string>();
  const value = manual?.project ?? stored.project;
  const assets = useMemo(
    () => ({ ...Object.fromEntries(stored.assets.map((asset) => [asset.id, asset])), ...audioUploads }),
    [stored.assets, audioUploads],
  );
  const editorAssets = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(assets).flatMap(([id, asset]) => {
          const preview = previewMedia[asset.url];
          return preview ? [[id, { ...asset, ...preview }]] : [];
        }),
      ),
    [assets, previewMedia],
  );
  const photosReady = value.shots.every(({ assetId }) => !!editorAssets[assetId]);
  const photoFailed = value.shots.some(({ assetId }) => previewFailures.has(assets[assetId]?.url));
  const changedRemotely = manual && stored.revision !== manual.revision;

  useEffect(() => () => scheduleAbort.current?.abort(), []);

  useEffect(() => {
    let disposed = false;
    void callTool<VoiceoverAccess>(app, "get_photo_video_voiceover_access", {}, "_meta")
      .then(({ monthlyMinutes }) => {
        if (!disposed) setNarrationLimit(monthlyMinutes);
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
    };
  }, [app]);

  useEffect(() => {
    void attachSelection(app, { kind: "photo_video", videoId: stored.id, revision: stored.revision }).catch(() => {});
  }, [app, stored.id, stored.revision]);

  useEffect(() => {
    setStored((previous) => (initial.revision > previous.revision ? initial : previous));
  }, [initial]);

  useEffect(() => {
    const controller = new AbortController();
    previewAbort.current = controller;
    return () => {
      controller.abort();
      previews.clear();
    };
  }, [previews]);

  useEffect(() => {
    const signal = previewAbort.current?.signal;
    if (!signal) return;
    for (const asset of stored.assets) {
      if (previews.has(asset.url)) continue;
      const preview = downloadPreviewAsset(app, initial.id, asset, signal);
      previews.set(asset.url, preview);
      void preview.then(
        (media) => {
          if (!signal.aborted) setPreviewMedia((previous) => ({ ...previous, [asset.url]: media }));
        },
        () => {
          if (!signal.aborted) setPreviewFailures((previous) => new Set([...previous, asset.url]));
        },
      );
    }
  }, [app, initial.id, previewAttempt, previews, stored.assets]);

  function retryPhotos() {
    for (const url of previewFailures) previews.delete(url);
    setPreviewFailures(new Set());
    retryPreview((attempt) => attempt + 1);
  }

  useEffect(() => {
    let disposed = false;
    const refresh = async () => {
      if (active.current || refreshing.current || document.hidden) return;
      refreshing.current = true;
      try {
        const next = await callTool<PhotoVideoView>(app, "get_photo_video", { videoId: initial.id });
        if (!disposed && !active.current) {
          setStored((previous) => (next.revision >= previous.revision ? next : previous));
        }
      } catch {
        // Keep the latest playable export visible while the connection recovers.
      } finally {
        refreshing.current = false;
      }
    };
    const timer = setInterval(() => void refresh(), 8000);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [app, initial.id]);

  async function save(project: VideoProject) {
    if (JSON.stringify(project) === JSON.stringify(stored.project)) return stored;
    const storedIds = new Set(stored.assets.map(({ id }) => id));
    const addedAudio = [...new Set([project.music?.assetId, project.voiceover?.assetId])].flatMap((id) =>
      id && !storedIds.has(id) && audioUploads[id] ? [audioUploads[id]] : [],
    );
    return callTool<PhotoVideoView>(app, "save_photo_video_editor", {
      videoId: stored.id,
      expectedRevision: manual?.revision ?? stored.revision,
      project,
      addedAudio,
    });
  }

  async function generate(project: VideoProject, signal: AbortSignal, progress: (message: string) => void) {
    if (active.current) throw new Error("Wait for the current video action.");
    if (changedRemotely) throw new Error("Load the latest video before rendering your edits.");
    active.current = true;
    setBusy(true);
    setError("");
    try {
      signal.throwIfAborted();
      const current = await save(project);
      setStored(current);
      setManual(undefined);
      signal.throwIfAborted();
      if (current.video) return { ...current, video: current.video };
      let next = await callTool<PhotoVideoView>(app, "render_photo_video", {
        videoId: current.id,
        expectedRevision: current.revision,
      });
      setStored(next);
      signal.throwIfAborted();
      progress("Rendering your video");
      const deadline = Date.now() + 6 * 60_000;
      while (["queued", "rendering"].includes(next.status) && Date.now() < deadline) {
        await delay(signal);
        next = await callTool<PhotoVideoView>(app, "get_photo_video", { videoId: current.id });
        signal.throwIfAborted();
        if (next.revision !== current.revision) {
          setStored(next);
          throw new Error("The project changed. Render its latest version.");
        }
        setStored(next);
      }
      if (!next.video) {
        throw new Error(
          next.status === "failed"
            ? "The video could not be rendered. Try again."
            : "The render is still running. Check back shortly.",
        );
      }
      return { ...next, video: next.video };
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  async function schedule() {
    if (active.current || scheduleAbort.current || changedRemotely) return;
    const controller = new AbortController();
    scheduleAbort.current = controller;
    setScheduleProgress("Preparing your video…");
    try {
      const completed = await generate(value, controller.signal, setScheduleProgress);
      controller.signal.throwIfAborted();
      if (!completed.postUrl) throw new Error("Could not open the SimplePost composer.");
      const opened = await app.openLink({ url: completed.postUrl });
      if (opened.isError) throw new Error("Could not open the SimplePost composer.");
    } catch (error_) {
      if (!controller.signal.aborted)
        setError(error_ instanceof Error ? error_.message : "Could not prepare the video for scheduling.");
    } finally {
      scheduleAbort.current = null;
      setScheduleProgress(undefined);
    }
  }

  const runtime = useRef({ generate, stored, assets });
  runtime.current = { generate, stored, assets };
  const host = useMemo<VideoHost>(() => {
    const prepareDepth: NonNullable<VideoHost["prepareDepth"]> = async (assetId, signal, progress) => {
      signal.throwIfAborted();
      let pending = depths.get(assetId);
      if (!pending) {
        progress("Preparing depth map on SimplePost");
        pending = callTool<{ depthPng: string }>(
          app,
          "prepare_photo_video_depth",
          { videoId: initial.id, assetId },
          "_meta",
        )
          .then(({ depthPng }) => `data:image/png;base64,${depthPng}`)
          .catch((error: unknown) => {
            depths.delete(assetId);
            throw error;
          });
        depths.set(assetId, pending);
      }
      const url = await pending;
      signal.throwIfAborted();
      return url;
    };
    return {
      prepareDepth,
      async uploadAudio(file) {
        const uploadToHost = hostFileUpload();
        let url: string;
        if (uploadToHost) {
          const result = await callTool<{ publicUrl: string }>(
            app,
            "prepare_photo_video_upload",
            { videoId: initial.id, file: await uploadToHost(file) },
            "_meta",
          );
          url = result.publicUrl;
        } else {
          url = await uploadMedia(app, file);
        }
        const asset = {
          id: "audio-" + crypto.randomUUID(),
          url,
          name: file.name.slice(0, 180),
        };
        const media = { url, file };
        previews.set(url, Promise.resolve(media));
        setPreviewMedia((previous) => ({ ...previous, [url]: media }));
        setAudioUploads((previous) => ({ ...previous, [asset.id]: asset }));
        return { ...asset, ...media };
      },
      ...(narrationLimit > 0 && {
        async narrate(speech) {
          const signal = previewAbort.current?.signal;
          if (!signal) throw new Error("Open a video before generating a voiceover.");
          const asset = await callTool<EditorAsset>(
            app,
            "generate_photo_video_voiceover",
            { videoId: initial.id, speech },
            "_meta",
            150_000,
          );
          signal.throwIfAborted();
          const preview = downloadPreviewAsset(app, initial.id, asset, signal);
          previews.set(asset.url, preview);
          const media = await preview;
          signal.throwIfAborted();
          setPreviewMedia((previous) => ({ ...previous, [asset.url]: media }));
          setAudioUploads((previous) => ({ ...previous, [asset.id]: asset }));
          return { ...asset, ...media };
        },
      }),
      async render(project, profile, signal, progress) {
        const { generate, stored, assets } = runtime.current;
        if (profile === "export") {
          const rendered = await generate(project, signal, progress);
          return { url: rendered.video.url };
        }
        if (stored.video && JSON.stringify(project) === JSON.stringify(stored.project)) {
          return { url: stored.video.url };
        }
        if (typeof VideoEncoder === "undefined") {
          throw new TypeError("Choose Export MP4 to render and play the full cut on SimplePost.");
        }
        const ids = new Set([
          ...project.shots.map(({ assetId }) => assetId),
          project.music?.assetId,
          project.voiceover?.assetId,
        ]);
        const playableAssets = Object.fromEntries(
          await Promise.all(
            [...ids]
              .filter((id): id is string => !!id)
              .map(async (id) => {
                const asset = assets[id];
                const pending = asset && previews.get(asset.url);
                if (!pending) throw new Error("A photo or audio file is still loading. Try the preview again.");
                return [id, { ...asset, ...(await pending) }];
              }),
          ),
        );
        signal.throwIfAborted();
        return renderInBrowser(project, profile, signal, progress, playableAssets, prepareDepth);
      },
    };
  }, [app, depths, initial.id, narrationLimit, previews]);
  const playable = manual ? null : stored.video;
  const ready = stored.assets.length > 0;
  const showingPhotos = ready && photosReady;
  return (
    <main className="sp-editor space-y-3 p-3" aria-label="Simple Video">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-base font-semibold">{value.name}</h1>
        {!busy && ["queued", "rendering"].includes(stored.status) && (
          <p role="status" className="text-sm text-muted-foreground">
            {stored.status === "queued" ? "Video queued for rendering" : "Rendering on SimplePost…"}
          </p>
        )}
        {ready && (
          <Button
            type="button"
            size="sm"
            disabled={busy || !!scheduleProgress || !!changedRemotely || value.shots.length === 0}
            onClick={() => void schedule()}>
            Schedule
          </Button>
        )}
      </header>
      {playable && (
        <div className="flex flex-wrap items-end gap-3">
          <div className="[&_video]:max-h-64 [&_video]:max-w-full">
            <VideoPlayer video={{ url: playable.url }} />
          </div>
          <Button variant="outline" size="sm" onClick={() => void app.openLink({ url: stored.downloadUrl! })}>
            Download MP4
          </Button>
        </div>
      )}
      {changedRemotely && (
        <div className="flex items-center gap-2" role="status">
          <p>Chat updated this project. Load the new version to continue.</p>
          <Button type="button" variant="outline" size="sm" onClick={() => setManual(undefined)}>
            Load latest
          </Button>
        </div>
      )}
      {manual && !changedRemotely && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={async () => {
            active.current = true;
            setBusy(true);
            try {
              setError("");
              setStored(await save(value));
              setManual(undefined);
            } catch (error_) {
              setError(error_ instanceof Error ? error_.message : "Could not save your edits.");
            } finally {
              active.current = false;
              setBusy(false);
            }
          }}>
          Save edits
        </Button>
      )}
      {error && <p role="alert">{error}</p>}
      <SimplePostVideoEditor
        renderMode="backend"
        value={showingPhotos ? value : { ...value, shots: [] }}
        assets={editorAssets}
        host={host}
        narrationLimit={narrationLimit || undefined}
        onChange={(project) => setManual((current) => ({ project, revision: current?.revision ?? stored.revision }))}
        emptyPhotoState={
          showingPhotos ? undefined : photoFailed || stored.status === "import_failed" ? (
            <div className="space-y-3 px-4 text-center">
              <p role="alert">
                {photoFailed ? "Could not load photos for the preview." : "Could not import the photos."}
              </p>
              {photoFailed && (
                <Button type="button" size="sm" variant="outline" onClick={retryPhotos}>
                  Retry preview
                </Button>
              )}
            </div>
          ) : (
            <div className="sv-preview-loading" role="status">
              <LoaderCircle aria-hidden="true" />
              {ready ? "Preparing photo previews…" : "Importing photos…"}
            </div>
          )
        }
      />
      <VideoProgressDialog
        open={scheduleProgress !== undefined}
        title="Saving video…"
        progress={scheduleProgress}
        cancelLabel="Cancel"
        onCancel={() => scheduleAbort.current?.abort()}
      />
    </main>
  );
}

export function StandalonePhotoVideo({
  app,
  data,
  onOpen,
}: {
  app: App;
  data?: Launch;
  onOpen?: (video: PhotoVideoView) => void;
}) {
  const [project, setProject] = useState<PhotoVideoView>();
  const video = data && !("kind" in data) ? data : project;
  return video ? (
    <PhotoVideoEditor key={video.id} app={app} initial={video} />
  ) : (
    <PhotoVideoStart app={app} onOpen={onOpen ?? setProject} />
  );
}

function PhotoVideoWidget() {
  const { app, data, setData, toolError } = useMcpToolData("Simple Video", isPhotoVideo);
  if (toolError) return <p role="alert">{toolError}</p>;
  if (!app || !data) return <p role="status">Opening Simple Video…</p>;
  return <StandalonePhotoVideo app={app} data={data} onOpen={setData} />;
}

export function mountPhotoVideoWidget() {
  const root = document.querySelector("#root");
  if (!root) throw new Error("Simple Video editor root is missing.");
  createRoot(root).render(<PhotoVideoWidget />);
}
