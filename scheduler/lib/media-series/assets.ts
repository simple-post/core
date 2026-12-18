import { createHmac, randomUUID } from "node:crypto";
import { unlink } from "node:fs/promises";

import { MediaFileSchema, downloadToTempFile, generateFileKey, uploadFromBuffer } from "@simple-post/sdk";

import { appSettings } from "@/lib/config/runtime";
import { requireImageFitting } from "@/lib/features";
import { seriesRpc } from "@/lib/media-library/service";
import { LinkError } from "@/lib/partner/protocol";
import { hasPhotoVideoAccess } from "@/lib/photo-video/access";
import {
  maxProjects,
  createPhotoVideo,
  readPhotoVideo,
  queuePhotoVideo,
  photoVideoAttachment,
} from "@/lib/photo-video/service";
import { prisma } from "@/lib/prisma";
import { queueStorageDeletion } from "@/lib/utils/storage-lifecycle";
import type { MediaFile } from "@/types";

import { fitSeriesPhoto } from "./fit";
import { cutFor } from "./video";

import type { Batch } from "./plan";

async function preparePhotos(userId: string, row: Batch, platforms: string[], scope?: string | null) {
  const result: MediaFile[] = [];
  for (const assetId of row.assetIds) {
    const file = MediaFileSchema.parse(await seriesRpc(userId, { action: "export", assetId }, scope));
    if (file.type !== "image") throw new LinkError("Choose photos for this post.");
    const { bytes, filename, contentType } = await temporary(file, (path) =>
      fitSeriesPhoto(path, platforms, row.crop, row.assetIds.length, row.format === "video"),
    );
    const url = await uploadFromBuffer(bytes, generateFileKey(userId, filename), contentType);
    await prisma.$transaction((tx) => queueStorageDeletion(tx, userId, url));
    result.push({
      id: randomUUID(),
      type: "image",
      url,
      filename,
      size: bytes.length,
      contentType,
      altText: file.altText,
    });
  }
  return result;
}

function cutKey(userId: string, row: Batch) {
  // Only a project created for this exact shot list can satisfy a preview or a retry.
  const cut = row.cut ? cutFor(row) : undefined;
  return (
    "series:" +
    createHmac("sha256", appSettings.POST_MEDIA_SECRET!)
      .update(JSON.stringify([userId, row.assetIds, cut ?? row.motion, new Date().toISOString().slice(0, 10)]))
      .digest("hex")
  );
}

// Reject an oversized initial plan before any day reaches the calendar.
// The hosted service still enforces the limit transactionally at render time.
export async function checkVideos(userId: string, rows: Batch[]) {
  if (!(await hasPhotoVideoAccess(userId))) throw new LinkError("Video creation is unavailable.", 403);
  const projects = await prisma.photoVideoProject.findMany({
    where: { userId, expiresAt: { gt: new Date() } },
    select: { requestKey: true },
  });
  const existing = new Set(projects.map((p) => p.requestKey));
  const needed = new Set(rows.map((row) => cutKey(userId, row)).filter((key) => !existing.has(key)));
  if (projects.length + needed.size > maxProjects)
    throw new LinkError(
      "This series needs " +
        needed.size +
        " new videos. You can create " +
        Math.max(0, maxProjects - projects.length) +
        " more right now. Use fewer videos or try again later.",
      429,
    );
}

export async function video(userId: string, row: Batch, scope?: string | null) {
  if (row.format !== "video" || !(await hasPhotoVideoAccess(userId)))
    throw new LinkError("Video creation is unavailable.", 403);
  const cut = row.cut ? cutFor(row) : undefined;
  const requestKey = cutKey(userId, row);
  const existing = await prisma.photoVideoProject.findUnique({ where: { userId_requestKey: { userId, requestKey } } });
  const inputs = existing ? [] : await preparePhotos(userId, row, [], scope);
  let view = existing
    ? await readPhotoVideo(userId, existing.id)
    : await createPhotoVideo(
        userId,
        requestKey,
        inputs.map((f) => ({ url: f.url, filename: f.filename })),
        { aspectRatio: "9:16", motion: row.motion, secondsPerPhoto: 2 },
        cut,
      );
  if (
    view.revision !== 0 ||
    view.status.includes("failed") ||
    (existing && view.status === "importing" && existing.createdAt.getTime() < Date.now() - 600_000)
  )
    throw new LinkError("Video preparation failed or changed. Choose a different motion or photo order.");
  if (view.status === "draft") view = await queuePhotoVideo(userId, view.id, 0);
  return { id: view.id, stage: view.status, file: view.video ? await photoVideoAttachment(userId, view.id, 0) : null };
}

export async function temporary<T>(file: Pick<MediaFile, "url">, work: (path: string) => Promise<T>) {
  const path = await downloadToTempFile(file.url, undefined, 256 * 1024 * 1024);
  try {
    return await work(path);
  } finally {
    await unlink(path).catch(() => undefined);
  }
}

export async function assets(
  userId: string,
  row: Batch,
  platforms: string[],
  scope?: string | null,
): Promise<MediaFile[] | null> {
  if (row.format === "video") {
    const { file } = await video(userId, row, scope);
    return file ? [file] : null;
  }
  if (row.crop !== "original") await requireImageFitting(userId);
  return preparePhotos(userId, row, platforms, scope);
}
