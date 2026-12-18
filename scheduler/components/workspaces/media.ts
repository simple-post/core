import type { Variant } from "@/lib/workspaces/contracts";
import type { MediaFile, ThreadSegment } from "@/types";

import type { FileInfo } from "./types";

export function workspaceFilesPath(workspaceId: string) {
  return `/api/v1/workspaces/${workspaceId}/files`;
}

export function workspaceFileUrl(workspaceId: string, file: Pick<FileInfo, "id" | "url">) {
  return file.url ?? `${workspaceFilesPath(workspaceId)}/${file.id}`;
}

export function workspaceMedia(workspaceId: string, file: FileInfo, size = file.size ?? 0): MediaFile {
  let type: "image" | "video" | "document" = "image";
  if (file.mime.startsWith("video/")) {
    type = "video";
  } else if (file.mime === "application/pdf") {
    type = "document";
  }
  return {
    id: file.id,
    filename: file.filename,
    contentType: file.mime,
    type,
    url: workspaceFileUrl(workspaceId, file),
    size,
  };
}

export function variantMedia(id: string, files: FileInfo[], variant?: Pick<Variant, "fileIds">) {
  return (variant?.fileIds ?? []).flatMap((key) => {
    const file = files.find((f) => f.id === key);
    return file ? [workspaceMedia(id, file)] : [];
  });
}

export function workspaceThread(id: string, files: FileInfo[], variant: Pick<Variant, "thread">): ThreadSegment[] {
  return (variant.thread ?? []).map((segment) => ({
    message: segment.message,
    media: variantMedia(id, files, segment),
  }));
}

/** The workspace library file behind a composer media item or thumbnail URL, if it is one. */
export function workspaceFileId(workspaceId: string, files: FileInfo[], url: string | undefined) {
  if (!url) return undefined;
  const prefix = workspaceFilesPath(workspaceId) + "/";
  return (
    files.find((file) => file.url && file.url === url)?.id ??
    (url.startsWith(prefix) ? url.slice(prefix.length) : undefined)
  );
}
