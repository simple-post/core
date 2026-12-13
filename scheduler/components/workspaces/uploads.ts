"use client";

import { useMemo } from "react";

import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { WEB_UPLOAD_MAX_BYTES } from "@/lib/media-limits";
import type { MediaFile } from "@/types";

import { workspaceFilesPath, workspaceMedia } from "./media";
import { request, type FileInfo } from "./types";

export interface ComposerUploads {
  storeFile: (file: File) => Promise<MediaFile>;
  storeThumbnail: (file: File) => Promise<string>;
  maxFileSize: number;
}

/**
 * Team posts keep their media private in the workspace file library instead of
 * the Personal upload bucket. Composer media uploads go there when a workspace
 * is set; Personal keeps the default upload flow (undefined).
 */
export function useComposerUploads(workspaceId: string | null | undefined): ComposerUploads | undefined {
  const { copy } = useUiCopy();
  return useMemo(() => {
    if (!workspaceId) return undefined;
    const storeFile = async (file: File) => {
      const info = await request<FileInfo>(
        copy,
        `${workspaceFilesPath(workspaceId)}?name=${encodeURIComponent(file.name)}`,
        { method: "POST", body: file },
      );
      return workspaceMedia(workspaceId, info, file.size);
    };
    return {
      storeFile,
      storeThumbnail: async (file: File) => {
        const thumbnail = await storeFile(file);
        return thumbnail.url;
      },
      maxFileSize: WEB_UPLOAD_MAX_BYTES,
    };
  }, [copy, workspaceId]);
}
