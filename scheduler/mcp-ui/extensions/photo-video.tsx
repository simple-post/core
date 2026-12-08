import { useEffect, useMemo, useRef, useState } from "react";

import { type App } from "@modelcontextprotocol/ext-apps";
import { type VideoProject } from "@simple-post/video-core";
import { VideoEditor, VideoPlayer, renderInBrowser, type EditorAsset, type VideoHost } from "@simple-post/video-editor";
import { createRoot } from "react-dom/client";

import { Button } from "../../components/ui/button";
import { useMcpToolData } from "../use-mcp-tool-data";

import { attachSelection, callTool, hostFileUpload } from "./host";

import type { PhotoVideoView } from "../../lib/photo-video/service";

import "./design-system.css";
import "@simple-post/video-editor/style.css";
import "../../components/browser-video-editor.css";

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

function PhotoVideoStart({ app, onOpen }: { app: App; onOpen: (video: PhotoVideoView) => void }) {
  const [files, setFiles] = useState<File[]>([]);
  const [requestKey, setRequestKey] = useState(() => crypto.randomUUID());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function create() {
    setBusy(true);
    setError("");
    try {
      const uploadToHost = hostFileUpload();
      const photos = uploadToHost
        ? { files: await Promise.all(files.map((file) => uploadToHost(file))) }
        : { photoUrls: await Promise.all(files.map((file) => uploadMedia(app, file))) };
      onOpen(await callTool<PhotoVideoView>(app, "create_photo_video", { requestKey, ...photos }));
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : "Could not open the editor.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="sp-editor space-y-3 p-4" aria-label="Simple Video">
      <h1 className="text-base font-semibold">Simple Video</h1>
      <label className="flex flex-col gap-2 text-sm">
        Choose 2–12 photos
        <input
          type="file"
          accept="image/jpeg,image/png,image/webp,.jpeg,.jpg,.png,.webp"
          multiple
          disabled={busy}
          onChange={(event) => {
            setFiles([...(event.target.files ?? [])]);
            setRequestKey(crypto.randomUUID());
            setError("");
          }}
        />
      </label>
      <Button
        size="sm"
        type="button"
        disabled={busy || files.length < 2 || files.length > 12}
        onClick={() => void create()}>
        {busy ? "Importing photos…" : "Create video"}
      </Button>
      {error && <p role="alert">{error}</p>}
    </main>
  );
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
  const value = manual?.project ?? stored.project;
  const assets = useMemo(
    () => ({ ...Object.fromEntries(stored.assets.map((asset) => [asset.id, asset])), ...audioUploads }),
    [stored.assets, audioUploads],
  );
  const changedRemotely = manual && stored.revision !== manual.revision;

  useEffect(() => {
    void attachSelection(app, { kind: "photo_video", videoId: stored.id, revision: stored.revision }).catch(() => {});
  }, [app, stored.id, stored.revision]);

  useEffect(() => {
    setStored((previous) => (initial.revision > previous.revision ? initial : previous));
  }, [initial]);

  useEffect(() => {
    return () => {
      for (const depth of depths.values())
        void depth.then(
          (url) => URL.revokeObjectURL(url),
          () => {},
        );
      depths.clear();
    };
  }, [depths]);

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
      const current = await save(project);
      setStored(current);
      setManual(undefined);
      let next = await callTool<PhotoVideoView>(app, "render_photo_video", {
        videoId: current.id,
        expectedRevision: current.revision,
      });
      setStored(next);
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
      return { url: next.video.url };
    } finally {
      active.current = false;
      setBusy(false);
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
          .then(({ depthPng }) => {
            const bytes = Uint8Array.from(atob(depthPng), (character) => character.codePointAt(0)!);
            return URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
          })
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
        const asset = {
          id: "audio-" + crypto.randomUUID(),
          url: await uploadMedia(app, file),
          name: file.name.slice(0, 180),
        };
        setAudioUploads((previous) => ({ ...previous, [asset.id]: asset }));
        return asset;
      },
      render(project, profile, signal, progress) {
        const { generate, stored, assets } = runtime.current;
        if (profile === "export") return generate(project, signal, progress);
        if (stored.video && JSON.stringify(project) === JSON.stringify(stored.project)) {
          return Promise.resolve({ url: stored.video.url });
        }
        if (typeof VideoEncoder === "undefined") {
          return Promise.reject(new Error("Choose Export MP4 to render and play the full cut on SimplePost."));
        }
        return renderInBrowser(project, profile, signal, progress, assets, prepareDepth);
      },
    };
  }, [app, depths, initial.id]);
  const playable = manual ? null : stored.video;
  const ready = stored.assets.length > 0;
  return (
    <main className="sp-editor space-y-3 p-3" aria-label="Simple Video">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-base font-semibold">{value.name}</h1>
        {!busy && ["queued", "rendering"].includes(stored.status) && (
          <p role="status" className="text-sm text-muted-foreground">
            {stored.status === "queued" ? "Video queued for rendering" : "Rendering on SimplePost…"}
          </p>
        )}
        {playable && stored.postUrl && (
          <Button size="sm" onClick={() => void app.openLink({ url: stored.postUrl! })}>
            Schedule or publish with SimplePost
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
      {ready ? (
        <div className="post-video-editor">
          <VideoEditor
            theme="simple-post"
            renderMode="backend"
            value={value}
            assets={assets}
            host={host}
            onChange={(project) =>
              setManual((current) => ({ project, revision: current?.revision ?? stored.revision }))
            }
          />
        </div>
      ) : (
        <p role="status">{stored.status === "import_failed" ? "Could not import the photos." : "Importing photos…"}</p>
      )}
    </main>
  );
}

function PhotoVideoWidget() {
  const { app, data, setData, toolError } = useMcpToolData("Simple Video", isPhotoVideo);
  if (toolError) return <p role="alert">{toolError}</p>;
  if (!app || !data) return <p role="status">Opening Simple Video…</p>;
  if ("kind" in data) return <PhotoVideoStart app={app} onOpen={setData} />;
  return <PhotoVideoEditor key={data.id} app={app} initial={data} />;
}

export function mountPhotoVideoWidget() {
  const root = document.querySelector("#root");
  if (!root) throw new Error("Simple Video editor root is missing.");
  createRoot(root).render(<PhotoVideoWidget />);
}
