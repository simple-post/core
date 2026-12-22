import { callTool } from "./host";

import type { App } from "@modelcontextprotocol/ext-apps";
import type { EditorAsset } from "@simple-post/video-editor";

export type PreviewMedia = Pick<EditorAsset, "url" | "file">;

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
