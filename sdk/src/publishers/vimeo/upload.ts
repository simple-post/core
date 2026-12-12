import { open, type FileHandle } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

import { vimeoRequest, VimeoError } from "./client";

import { record, string } from "../../social/shared";
import { PostError, PostErrorType, type PostResult } from "../../types";

import type { Content, VimeoOptions } from "../../types/post";

const CHUNK_SIZE = 8 * 1024 * 1024;
const PRIVACY = { private: "nobody", public: "anybody", unlisted: "unlisted" } as const;

function uploadUrl(candidate: unknown): URL | undefined {
  if (typeof candidate !== "string" || !URL.canParse(candidate)) return;
  const url = new URL(candidate);
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    !/^(?:[a-z0-9-]+\.)*tus\.vimeo\.com$/u.test(url.hostname)
  )
    return;
  return url;
}

function offset(response: Response): number {
  const value = response.headers.get("upload-offset");
  return value && /^\d+$/u.test(value) ? Number(value) : -1;
}

// A TUS link is itself a short-lived credential. The API bearer token must
// never be attached here, including when recovering a partial upload.
async function tus(url: URL, position?: number, bytes?: Uint8Array<ArrayBuffer>) {
  const response = await fetch(url, {
    method: bytes ? "PATCH" : "HEAD",
    headers: {
      "Tus-Resumable": "1.0.0",
      ...(bytes ? { "Upload-Offset": String(position), "Content-Type": "application/offset+octet-stream" } : {}),
    },
    body: bytes,
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(120_000),
  }).catch(() => {});
  await response?.body?.cancel().catch(() => {});
  return response;
}

async function send(file: FileHandle, size: number, url: URL, id: string) {
  const failed = new VimeoError(
    "uncertain",
    `Vimeo did not confirm the upload for video ${id}. Check your library before retrying.`,
  );
  let position = 0;
  let retries = 0;
  while (position < size) {
    const bytes = new Uint8Array(Math.min(size - position, CHUNK_SIZE));
    const { bytesRead } = await file.read(bytes, 0, bytes.length, position);
    if (bytesRead !== bytes.length) throw failed;
    const end = position + bytesRead;
    const patch = await tus(url, position, bytes);
    if (patch?.status === 204 && offset(patch) === end) {
      position = end;
      retries = 0;
      continue;
    }
    if (patch && patch.status < 500 && ![204, 408, 409].includes(patch.status)) throw failed;
    // A disconnected PATCH may have committed some or all of its bytes.
    // Probe the same resource before sending another byte. Never repeat POST.
    if (++retries > 3) throw failed;
    await delay(250 * 2 ** (retries - 1));
    const probe = await tus(url);
    if (!probe?.ok || probe.headers.get("upload-length") !== String(size)) throw failed;
    const accepted = offset(probe);
    if (!Number.isSafeInteger(accepted) || accepted < position || accepted > end) throw failed;
    position = accepted;
  }
}

export async function uploadVimeoVideo(token: string, content: Content, options?: VimeoOptions): Promise<PostResult> {
  const video = content.media?.[0];
  if (video?.type !== "video" || !video.path)
    throw new PostError(PostErrorType.INVALID_CONTENT, "Prepare a local video file for Vimeo.");
  const file = await open(video.path, "r").catch(() => {});
  if (!file) throw new PostError(PostErrorType.INVALID_CONTENT, "Could not open the Vimeo video file.");
  try {
    const stat = await file.stat();
    if (!stat.isFile() || !Number.isSafeInteger(stat.size) || stat.size <= 0)
      throw new PostError(PostErrorType.INVALID_CONTENT, "Choose a non-empty video file.");
    const privacyStatus = options?.privacyStatus ?? "private";
    const view = PRIVACY[privacyStatus];
    const result = await vimeoRequest(token, "me/videos", {
      body: {
        upload: { approach: "tus", size: String(stat.size) },
        name: options?.title?.trim() || video.title?.trim() || "Untitled video",
        description: options?.description?.trim() || video.description?.trim() || content.text?.trim() || undefined,
        privacy: { view },
      },
    });
    const id = /^\/videos\/([1-9]\d{0,18})$/u.exec(string(result.uri) ?? "")?.[1];
    const upload = record(result.upload);
    const target = uploadUrl(upload.upload_link);
    if (!id || !target || record(result.privacy).view !== view || (upload.approach && upload.approach !== "tus")) {
      throw new VimeoError(
        "uncertain",
        "Vimeo did not confirm a safe upload destination and the selected privacy. No video bytes were sent. Check your library before retrying.",
      );
    }
    await send(file, stat.size, target, id);
    const link = string(result.link);
    const url =
      link && new RegExp(`^https://vimeo[.]com/${id}(?:/[a-zA-Z0-9]+)?/?$`, "u").test(link)
        ? link
        : `https://vimeo.com/${id}`;
    return {
      id,
      url,
      error: PostErrorType.NO_ERROR,
      extraData: { platformData: { privacyStatus, status: "processing" } },
    };
  } finally {
    await file.close().catch(() => {});
  }
}
