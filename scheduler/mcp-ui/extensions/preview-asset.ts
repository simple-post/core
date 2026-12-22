import { callTool } from "./host";

import type { App } from "@modelcontextprotocol/ext-apps";
import type { EditorAsset } from "@simple-post/video-editor";

export type PreviewMedia = Pick<EditorAsset, "url" | "file">;

async function inlineMediaUrl(blob: Blob) {
  // The host can allow data: images while blocking blob: in img-src.
  // Inline photo and depth textures work without expanding the host's CSP.
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => resolve(reader.result as string), { once: true });
    reader.addEventListener("error", () => reject(new Error("Could not read the preview photo.")), { once: true });
    reader.readAsDataURL(blob);
  });
}

export async function downloadPreviewAsset(
  app: App,
  owner: { videoId: string; assetId: string } | { sessionId: string },
  asset: Pick<EditorAsset, "url">,
  signal: AbortSignal,
): Promise<PreviewMedia> {
  const chunks: BlobPart[] = [];
  let offset = 0;
  for (;;) {
    signal.throwIfAborted();
    const chunk = await callTool<{ type: string; base64: string; next: number | null }>(
      app,
      "videoId" in owner ? "read_photo_video_asset" : "read_post_video_photo",
      "videoId" in owner ? { ...owner, offset } : { ...owner, url: asset.url, offset },
      "_meta",
    );
    signal.throwIfAborted();
    const bytes = Uint8Array.from(atob(chunk.base64), (character) => character.codePointAt(0)!);
    chunks.push(bytes);
    if (chunk.next === null) {
      const file = new Blob(chunks, { type: chunk.type });
      if (chunk.type.startsWith("image/")) return { url: await inlineMediaUrl(file) };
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

type DraftTexture = { url: string; photo: string; depth: string; layers?: string };

// Share one session read across the shots. Editors can stay open beyond the lifetime of a link.
export function draftTextures(app: App, sessionId: string) {
  let pending: Promise<DraftTexture[]> | undefined;
  let refreshAt = 0;
  const depthMaps = new Map<string, string>();
  async function links(url: string) {
    if (!pending || Date.now() >= refreshAt) {
      refreshAt = Date.now() + 4 * 60_000;
      pending = callTool<{ draftVideoPhotos?: DraftTexture[] }>(app, "read_post_editor_session", { sessionId }, "_meta")
        .then((meta) => meta.draftVideoPhotos ?? [])
        .catch(() => []);
    }
    const entries = await pending;
    return entries.find((link) => link.url === url);
  }

  return async (url: string, kind: "photo" | "depth" | "layers", signal: AbortSignal) => {
    const key = JSON.stringify([kind, url]);
    const cached = kind !== "photo" && depthMaps.get(key);
    if (cached) return cached;
    const entry = await links(url);
    const link = entry?.[kind];
    signal.throwIfAborted();
    if (!link) {
      pending = undefined;
      return;
    }
    const response = await fetch(link, { credentials: "omit", redirect: "error", signal }).catch(() => undefined);
    signal.throwIfAborted();
    if (response && !response.ok) {
      pending = undefined;
      throw new Error(kind === "photo" ? "Could not read the selected photo." : "Could not prepare depth.");
    }
    const source = response ? await inlineMediaUrl(await response.blob()) : await inlineTexture(link, signal);
    signal.throwIfAborted();
    if (kind !== "photo") depthMaps.set(key, source);
    return source;
  };
}

// Some embedded browsers permit images from the app origin but restrict fetch.
// Keep a local copy so a later export never depends on an expired URL.
async function inlineTexture(link: string, signal: AbortSignal) {
  const image = new Image();
  image.crossOrigin = "anonymous";
  image.src = link;
  await image.decode();
  signal.throwIfAborted();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not read the selected photo.");
  context.drawImage(image, 0, 0);
  return canvas.toDataURL();
}

// Use the same write-authorized working-copy upload for full previews and exports.
// The server schedules unused objects for cleanup. Only the chosen export is attached.
export async function storeDraftVideo(
  app: App,
  sessionId: string,
  prepareUpload: () => Promise<string | undefined>,
  file: Blob,
  signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted();
  const destination = await prepareUpload();
  signal.throwIfAborted();
  const options: RequestInit = {
    headers: { "Content-Type": "video/mp4" },
    credentials: "omit",
    redirect: "error",
    body: file,
    signal,
  };
  if (destination) {
    const response = await fetch(destination, { ...options, method: "POST" });
    if (!response.ok) throw new Error("Video upload failed. Try again or open the editor in your browser.");
    const uploaded = await response.json();
    if (typeof uploaded.url !== "string") throw new Error("The video upload could not be prepared.");
    return uploaded.url;
  }
  const result = await app.callServerTool({
    name: "prepare_post_video_upload",
    arguments: { sessionId, size: file.size },
  });
  signal.throwIfAborted();
  const upload = result._meta;
  if (result.isError || typeof upload?.uploadUrl !== "string" || typeof upload.publicUrl !== "string")
    throw new Error("The video upload could not be prepared.");
  const response = await fetch(upload.uploadUrl, { ...options, method: "PUT" });
  if (!response.ok) throw new Error("Video upload failed. Try again or open the editor in your browser.");
  return upload.publicUrl;
}
