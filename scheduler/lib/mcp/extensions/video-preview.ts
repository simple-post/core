import { createHmac, timingSafeEqual } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";

import { Feature } from "@prisma/client";
import { getOwnedStorageKeyFromUrl } from "@simple-post/sdk";
import { z } from "zod";

import { appSettings } from "@/lib/config/runtime";
import { env } from "@/lib/env";
import { hasFeature } from "@/lib/features";
import { getAppBaseUrl } from "@/lib/mcp/config";
import { readBounded } from "@/lib/photo-video/preview-chunk";
import { photoBytes } from "@/lib/photo-video/project";
import { prisma } from "@/lib/prisma";

import { editorContentSchema, type EditorContent } from "./contracts";

const previewRequest = z.object({
  sessionId: z.string().uuid(),
  revision: z.coerce.number().int().nonnegative(),
  expires: z.coerce.number().int().positive(),
  index: z.coerce.number().int().nonnegative(),
  kind: z.enum(["photo", "depth", "layers"]),
});

function signature(params: z.infer<typeof previewRequest>) {
  const { sessionId, revision, expires, index, kind } = params;
  return createHmac("sha256", env.BETTER_AUTH_SECRET)
    .update(JSON.stringify(["draft-video-v1", sessionId, revision, expires, index, kind]))
    .digest("base64url");
}

export function draftPhotos(content: EditorContent, userId: string) {
  const urls = new Set<string>();
  for (const { media } of [content, ...Object.values(content.accountOverrides)]) {
    if (!media || media.length < 2 || media.length > 12 || !media.every((asset) => asset.type === "image")) continue;
    for (const { url } of media) if (getOwnedStorageKeyFromUrl(url, userId)) urls.add(url);
  }
  return [...urls];
}

// The installed post editor can read a session even when the host does not list the separate video tools.
// Only return links in the widget's _meta. Never include a storage URL in a request to the preview endpoint.
export function draftVideoMeta(
  userId: string,
  editor: { sessionId: string; revision: number; content: EditorContent },
) {
  const { sessionId, revision, content } = editor;
  const expires = Date.now() + 5 * 60_000;
  const link = (index: number, kind: "photo" | "depth" | "layers") => {
    const sig = signature({ sessionId, revision, expires, index, kind });
    const params = new URLSearchParams({
      sessionId,
      revision: String(revision),
      expires: String(expires),
      index: String(index),
      kind,
      sig,
    });
    return getAppBaseUrl() + "/mcp-ui/draft-photo?" + params;
  };
  const photos = draftPhotos(content, userId);
  if (photos.length === 0) return;
  return {
    draftVideoPhotos: photos.map((url, index) => ({
      url,
      photo: link(index, "photo"),
      depth: link(index, "depth"),
      layers: link(index, "layers"),
    })),
  };
}

export async function readDraftTexture(url: string, kind: "photo" | "depth" | "layers") {
  const signal = AbortSignal.timeout(kind === "layers" ? 180_000 : 25_000);
  const photo = await fetch(url, { redirect: "error", signal });
  const type = photo.headers.get("content-type")?.split(";")[0];
  if (!photo.ok || !type || !["image/jpeg", "image/png", "image/webp", "image/avif", "image/gif"].includes(type)) {
    await photo.body?.cancel();
    throw new Error("Could not read the selected photo.");
  }
  const bytes = await readBounded(photo, photoBytes);
  if (kind === "photo") return { bytes, type };
  const endpoint = appSettings.VIDEO_DEPTH_URL;
  const token = appSettings.VIDEO_DEPTH_TOKEN;
  if (!endpoint || !token) throw new Error("Parallax is unavailable. You can still use pan and zoom.");
  for (;;) {
    const response = await fetch(new URL(kind === "layers" ? "/v1/layers" : "/v1/depth", endpoint), {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": type },
      body: bytes,
      redirect: "error",
      signal,
    });
    if (response.status === 429) {
      await response.body?.cancel();
      await wait(1000, undefined, { signal });
      continue;
    }
    if (!response.ok || response.headers.get("content-type") !== "image/png")
      throw new Error("Could not prepare depth.");
    return { type: "image/png", bytes: await readBounded(response, photoBytes) };
  }
}

export async function resolveDraftTexture(query: URLSearchParams) {
  const parsed = previewRequest.safeParse(Object.fromEntries(query));
  if (!parsed.success || parsed.data.expires <= Date.now()) return;
  const sig = Buffer.from(query.get("sig") ?? "");
  const expected = Buffer.from(signature(parsed.data));
  if (sig.length !== expected.length || !timingSafeEqual(sig, expected)) return;
  const { sessionId, revision, index, kind } = parsed.data;
  const session = await prisma.postEditorSession.findFirst({
    where: { id: sessionId, revision, expiresAt: { gt: new Date() } },
    select: { userId: true, payload: true },
  });
  if (
    !session ||
    !(await hasFeature(session.userId, Feature.PLUGIN_EXTENSIONS)) ||
    !(await hasFeature(session.userId, Feature.VIDEO_EDITOR))
  )
    return;
  const url = draftPhotos(editorContentSchema.parse(session.payload), session.userId)[index];
  if (url) return readDraftTexture(url, kind);
}
