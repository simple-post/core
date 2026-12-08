import { useEffect, useMemo, useRef, useState } from "react";

import { type App } from "@modelcontextprotocol/ext-apps";
import { type VideoProject } from "@simple-post/video-core";
import { VideoEditor, VideoPlayer, renderInBrowser, type VideoHost } from "@simple-post/video-editor";
import { createRoot } from "react-dom/client";

import { Button } from "../../components/ui/button";
import { useMcpToolData } from "../use-mcp-tool-data";

import { callTool } from "./host";

import type { PhotoVideoView } from "../../lib/photo-video/service";

import "./design-system.css";
import "@simple-post/video-editor/style.css";
import "../../components/browser-video-editor.css";

function isPhotoVideo(value: unknown): value is PhotoVideoView {
  return typeof value === "object" && !!value && "project" in value && "revision" in value && "assets" in value;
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
  const value = manual?.project ?? stored.project;
  const assets = useMemo(() => Object.fromEntries(stored.assets.map((photo) => [photo.id, photo])), [stored.assets]);
  const changedRemotely = manual && stored.revision !== manual.revision;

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
    return callTool<PhotoVideoView>(app, "save_photo_video_editor", {
      videoId: stored.id,
      expectedRevision: manual?.revision ?? stored.revision,
      project,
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
      const deadline = Date.now() + 120_000;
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
    const prepareDepth = async () => {
      throw new Error("Hosted video supports pan and zoom.");
    };
    return {
      prepareDepth,
      render(project, profile, signal, progress) {
        const { generate, stored, assets } = runtime.current;
        if (profile === "export") return generate(project, signal, progress);
        if (stored.video && JSON.stringify(project) === JSON.stringify(stored.project)) {
          return Promise.resolve({ url: stored.video.url });
        }
        if (typeof VideoEncoder === "undefined") {
          return Promise.reject(new Error("Export MP4 to render the full cut on SimplePost."));
        }
        return renderInBrowser(project, profile, signal, progress, assets, undefined);
      },
    };
  }, []);
  const playable = manual ? null : stored.video;
  const ready = stored.assets.length > 0;
  return (
    <main className="sp-editor space-y-3 p-3" aria-label="Simple Video">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-base font-semibold">{value.name}</h1>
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
        <div className="post-video-editor hosted-photo-video">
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
  const { app, data, toolError } = useMcpToolData("Simple Video", isPhotoVideo);
  if (toolError) return <p role="alert">{toolError}</p>;
  if (!app || !data) return <p role="status">Opening Simple Video…</p>;
  return <PhotoVideoEditor key={data.id} app={app} initial={data} />;
}

export function mountPhotoVideoWidget() {
  const root = document.querySelector("#root");
  if (!root) throw new Error("Simple Video editor root is missing.");
  createRoot(root).render(<PhotoVideoWidget />);
}
