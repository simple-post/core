import { useContext, useCallback } from "react";

import { ALLOWED_MEDIA_TYPES, normalizeContentType } from "@simple-post/sdk/media-types";

import { MediaContext } from "@/components/partner-context";
import { sourceCopy } from "@/lib/i18n/source-copy";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { Counts } from "@/lib/media-library/usage";
import type { MediaFile } from "@/types";
export type Item = {
  blurHash?: string | null;
  usage?: Counts & { drafts?: number };
  analysisState?: "ready" | "pending" | "failed" | "missing";
  description?: string | null;
  id: string;
  name: string;
  mimeType: string;
  width: number | null;
  height: number | null;
  status: string;
  url: string | null;
  thumbnailUrl: string | null;
  analysis: { description: string; status: string } | null;
  pending: boolean;
  memberships: { albumId: string; sectionId: string; order: number }[];
};
export type Album = {
  id: string;
  name: string;
  version: number;
  unsorted: boolean;
  series?: boolean;
  imported?: boolean;
  connected?: boolean;
  sections: { id: string; title: string; _count: { sectionAssets: number } }[];
};
export type Shelf = {
  positionedMoves?: boolean;
  coverage?: Record<NonNullable<Item["analysisState"]>, number>;
  items: Item[];
  albums: Album[];
  total: number;
  consent: boolean | null;
  storageBytes: number;
  storageMiB: number;
  waiting: number;
  ai: { monthlyRemaining: number; monthlyLimit: number; configured: boolean };
};
export function useMediaRequest() {
  const workspaceId = useContext(MediaContext)?.workspaceId;
  const { copy } = useUiCopy();
  return useCallback(
    <T>(input: Record<string, unknown>) =>
      mediaRequest<T>({ ...input, workspaceId }).catch((error: Error) => {
        throw new Error(copy(error.message));
      }),
    [workspaceId, copy],
  );
}
export async function mediaRequest<T>(input: Record<string, unknown>): Promise<T> {
  const response = await fetch("/api/media", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok)
    throw new Error(typeof data?.error === "string" ? data.error : sourceCopy("Media is unavailable. Try again."));
  return data;
}
// Photo accepts more originals than the publishing SDK. Keep those formats
// local to the library so a storage upload never widens the posting allowlist.
const libraryFormats = new Map([
  ["heic", "image/heic"],
  ["heif", "image/heif"],
  ["avif", "image/avif"],
  ["tif", "image/tiff"],
  ["tiff", "image/tiff"],
]);
const supported = new Set([...ALLOWED_MEDIA_TYPES, ...libraryFormats.values()]);
export const UNSUPPORTED_FILE = sourceCopy("Unsupported file format. Choose a photo or video supported by Media.");
export function libraryMimeType(file: Pick<File, "type" | "name">) {
  const reported = file.type.split(";")[0].trim().toLowerCase();
  const type =
    normalizeContentType(reported === "application/octet-stream" ? "" : reported, file.name) ??
    libraryFormats.get(file.name.split(".").pop()?.toLowerCase() ?? "");
  if (!type || type === "application/pdf" || !supported.has(type)) throw new Error(UNSUPPORTED_FILE);
  return type;
}

export async function saveToMedia(
  file: File,
  albumId?: string,
  sectionId?: string,
  requestKey = crypto.randomUUID(),
  sourceUrl?: string,
  workspaceId?: string | null,
) {
  if (file.size === 0) throw new Error(sourceCopy("This file is empty. Choose another photo or video."));
  if (file.size > 100 * 1024 * 1024) throw new Error(sourceCopy("Choose a file up to 100 MiB."));
  const mimeType = libraryMimeType(file);
  const ticket = await mediaRequest<{ url: string | null; uploadId: string; received?: boolean }>({
    action: "prepare",
    workspaceId,
    albumId,
    sectionId,
    file: { filename: file.name, size: file.size, mimeType, requestKey },
  });
  if (ticket.url && !ticket.received) {
    const transfer = await fetch(ticket.url, {
      method: "PUT",
      body: file,
      headers: { "Content-Type": mimeType },
      credentials: "omit",
    });
    if (!transfer.ok) throw new Error(sourceCopy("Upload failed. Try again."));
  }
  return mediaRequest<{ assetId: string }>({ action: "complete", uploadId: ticket.uploadId, sourceUrl, workspaceId });
}
export function attachMedia(assetIds: string[], workspaceId?: string | null) {
  return mediaRequest<{ media: MediaFile[] }>({ action: "import", assetIds, workspaceId });
}
