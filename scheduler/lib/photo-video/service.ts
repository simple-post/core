import { unlink } from "node:fs/promises";

import { Feature, Prisma, type PhotoVideoProject } from "@prisma/client";
import { generateFileKey, getKeyFromUrl, getOwnedStorageKeyFromUrl, uploadFromBuffer } from "@simple-post/sdk";
import { FPS, totalFrames, type VideoProject } from "@simple-post/video-core";
import sharp from "sharp";
import { type z } from "zod";

import { lockUserForQuota } from "@/lib/billing/subscriptions";
import { usersWithFeature } from "@/lib/features";
import { createLogger } from "@/lib/logger";
import { getAppBaseUrl } from "@/lib/mcp/config";
import { resolveUploadSource, type UploadMediaInput } from "@/lib/mcp/tools/media";
import { prisma } from "@/lib/prisma";
import { ApiError, BadRequestError, ConflictError, ForbiddenError, NotFoundError } from "@/lib/utils/errors";
import { queueStorageDeletion } from "@/lib/utils/storage-lifecycle";

import { photoVideoEnabled } from "./access";
import {
  assetsSchema,
  changeVideoProject,
  hostedProjectSchema,
  makeVideoProject,
  normalizedPhotoBytes,
  outputSchema,
  photoBytes,
  type settingsSchema,
} from "./project";

const log = createLogger("photo-video");
const day = 24 * 60 * 60 * 1000;
const leaseTime = 3 * 60_000;
const maxOutputBytes = 64 * 1024 * 1024;
const maxProjects = 5;
const maxRenders = 20;

async function getRecord(userId: string, id: string) {
  const record = await prisma.photoVideoProject.findFirst({ where: { userId, id, expiresAt: { gt: new Date() } } });
  if (!record) throw new NotFoundError("This video project has expired or is unavailable.");
  return record;
}

function view(record: PhotoVideoProject) {
  const project = hostedProjectSchema.parse(record.project);
  const output = outputSchema.nullable().parse(record.output);
  const video = output?.revision === record.revision ? output : null;
  return {
    id: record.id,
    revision: record.revision,
    status: record.renderState,
    expiresAt: record.expiresAt.toISOString(),
    project,
    assets: assetsSchema.parse(record.assets),
    video,
    downloadUrl: video?.url,
    postUrl: video ? `${getAppBaseUrl()}/schedule?fromVideo=${record.id}&revision=${video.revision}` : undefined,
    durationSec: totalFrames(project) / FPS,
  };
}

export type PhotoVideoView = ReturnType<typeof view>;

async function scratchUpload(userId: string, data: Buffer, name: string, type: string) {
  const key = generateFileKey(userId, name);
  const url = await uploadFromBuffer(data, key, type, {
    timeoutMs: 20_000,
    contentDisposition: type === "video/mp4" ? 'attachment; filename="photo-video.mp4"' : undefined,
  });
  await prisma.$transaction((tx) => queueStorageDeletion(tx, userId, url));
  return url;
}

async function ingestPhoto(userId: string, id: string, input: UploadMediaInput) {
  if (input.url && getKeyFromUrl(input.url) && !getOwnedStorageKeyFromUrl(input.url, userId)) {
    throw new ForbiddenError("Use media you own or photos attached to this chat.");
  }
  const { tempPath, filename, mimeType } = await resolveUploadSource(input, photoBytes);
  try {
    if (!["image/jpeg", "image/png", "image/webp"].includes(mimeType)) {
      throw new BadRequestError("Choose JPEG, PNG or WebP photos.");
    }
    const photo = await sharp(tempPath, { limitInputPixels: 40_000_000 })
      .rotate()
      .resize(1600, 1600, { fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: 78 })
      .toBuffer()
      .catch(() => {
        throw new BadRequestError("One of the photos could not be decoded. Try a smaller JPEG or PNG.");
      });
    if (photo.length > normalizedPhotoBytes) throw new BadRequestError("A photo is too detailed. Try a smaller image.");
    const url = await scratchUpload(userId, photo, "photo-video-input.jpg", "image/jpeg");
    return { id, name: filename.slice(0, 180), url };
  } finally {
    await unlink(tempPath).catch(() => undefined);
  }
}

export async function createPhotoVideo(
  userId: string,
  requestKey: string,
  inputs: UploadMediaInput[],
  settings: z.infer<typeof settingsSchema>,
) {
  const placeholderAssets = inputs.map((_, index) => ({ id: `photo-${index + 1}`, url: "", name: "" }));
  let project: VideoProject;
  try {
    project = makeVideoProject(placeholderAssets, settings);
  } catch {
    throw new BadRequestError("Set a valid shot order and timing, up to 30 seconds in total.");
  }
  const reservation = await prisma.$transaction(async (tx) => {
    await lockUserForQuota(tx, userId);
    const previous = await tx.photoVideoProject.findUnique({ where: { userId_requestKey: { userId, requestKey } } });
    if (previous) return { record: previous, existing: true };
    const recent = await tx.photoVideoProject.count({ where: { userId, expiresAt: { gt: new Date() } } });
    if (recent >= maxProjects) throw new ApiError("You can prepare up to five video projects in 24 hours.", 429);
    const record = await tx.photoVideoProject.create({
      data: {
        userId,
        requestKey,
        project,
        assets: [],
        renderState: "importing",
        expiresAt: new Date(Date.now() + day),
      },
    });
    return { record, existing: false };
  });
  const { record } = reservation;
  if (reservation.existing) return view(await getRecord(userId, record.id));
  try {
    const assets: z.infer<typeof assetsSchema> = [];
    for (let index = 0; index < inputs.length; index += 2) {
      const pairs = inputs
        .slice(index, index + 2)
        .map((input, offset) => ingestPhoto(userId, placeholderAssets[index + offset].id, input));
      const batch = await Promise.allSettled(pairs);
      for (const result of batch) {
        if (result.status === "rejected") throw result.reason;
        assets.push(result.value);
      }
    }
    return view(
      await prisma.photoVideoProject.update({
        where: { id: record.id },
        data: { assets, renderState: "draft" },
      }),
    );
  } catch (error) {
    await prisma.photoVideoProject.updateMany({
      where: { id: record.id, renderState: "importing" },
      data: { renderState: "import_failed" },
    });
    throw error;
  }
}

export async function readPhotoVideo(userId: string, id: string) {
  return view(await getRecord(userId, id));
}

export async function updatePhotoVideo(
  userId: string,
  id: string,
  revision: number,
  settings: z.infer<typeof settingsSchema> | undefined,
  replacement: unknown,
) {
  const record = await getRecord(userId, id);
  const current = view(record);
  if (current.revision !== revision)
    throw new ConflictError("The video changed. Open the latest version and try again.");
  if (current.assets.length === 0) throw new ConflictError("The project's photos are unavailable.");
  const assetIds = new Set(current.assets.map(({ id }) => id));
  let project: VideoProject;
  try {
    project = settings ? changeVideoProject(current.project, settings) : hostedProjectSchema.parse(replacement);
    if (project.shots.some((shot) => !assetIds.has(shot.assetId))) throw new Error("Unknown photo");
  } catch {
    throw new BadRequestError(
      "Use the existing project photos, still, pan or zoom motion, and a cut of up to 30 seconds.",
    );
  }
  if (JSON.stringify(project) === JSON.stringify(current.project)) return current;
  const saved = await prisma.photoVideoProject.updateMany({
    where: { id, userId, revision },
    data: { project, revision: { increment: 1 }, output: Prisma.DbNull, renderState: "draft", leaseUntil: null },
  });
  if (!saved.count) throw new ConflictError("The video changed. Open the latest version and try again.");
  return readPhotoVideo(userId, id);
}

export async function queuePhotoVideo(userId: string, id: string, revision: number) {
  return prisma.$transaction(async (tx) => {
    await lockUserForQuota(tx, userId);
    const record = await tx.photoVideoProject.findFirst({ where: { id, userId, expiresAt: { gt: new Date() } } });
    if (!record) throw new NotFoundError("This video project has expired or is unavailable.");
    if (record.revision !== revision)
      throw new ConflictError("The video changed. Open the latest version and try again.");
    const current = view(record);
    if (current.video || ["queued", "rendering"].includes(record.renderState)) return current;
    if (current.assets.length === 0) throw new ConflictError("The project's photos are unavailable.");
    const recent = await tx.photoVideoProject.aggregate({
      where: { userId, expiresAt: { gt: new Date() } },
      _sum: { renderAttempts: true },
    });
    if ((recent._sum.renderAttempts ?? 0) >= maxRenders) {
      throw new ApiError("You have reached the 24-hour video rendering limit.", 429);
    }
    return view(
      await tx.photoVideoProject.update({
        where: { id, revision },
        data: { renderState: "queued", renderAttempts: { increment: 1 } },
      }),
    );
  });
}

async function claimPhotoVideo(id?: string) {
  return prisma.$transaction(async (tx) => {
    const [lock] = await tx.$queryRaw<Array<{ acquired: boolean }>>`
      SELECT pg_try_advisory_xact_lock(hashtextextended('simplepost-photo-video-render', 0)) AS acquired
    `;
    if (!lock?.acquired) return null;
    const now = new Date();
    const active = await tx.photoVideoProject.findFirst({
      where: { renderState: "rendering", leaseUntil: { gt: now } },
      select: { id: true },
    });
    if (active) return null;
    const record = await tx.photoVideoProject.findFirst({
      where: {
        id,
        user: usersWithFeature(Feature.VIDEO_EDITOR),
        expiresAt: { gt: now },
        OR: [{ renderState: "queued" }, { renderState: "rendering", leaseUntil: { lte: now } }],
      },
      orderBy: { createdAt: "asc" },
    });
    if (!record) return null;
    const claim = new Date(now.getTime() + leaseTime);
    const claimed = await tx.photoVideoProject.updateMany({
      where: { id: record.id, revision: record.revision },
      data: { renderState: "rendering", leaseUntil: claim },
    });
    return claimed.count ? { record, claim } : null;
  });
}

async function renderProject(record: PhotoVideoProject, claim: Date) {
  const { id, userId, revision } = record;
  const finish = (data: Prisma.PhotoVideoProjectUpdateManyMutationInput) =>
    prisma.photoVideoProject.updateMany({
      where: { id, revision, renderState: "rendering", leaseUntil: claim },
      data: { ...data, leaseUntil: null },
    });
  try {
    const { project, assets } = view(record);
    const photos = Object.create(null) as Record<string, string>;
    for (const asset of assets) {
      if (!project.shots.some(({ assetId }) => assetId === asset.id)) continue;
      if (!getOwnedStorageKeyFromUrl(asset.url, userId)) throw new Error("Invalid photo ownership");
      const source = await fetch(asset.url, { redirect: "error", signal: AbortSignal.timeout(8000) });
      if (!source.ok || source.headers.get("content-type") !== "image/jpeg") throw new Error("Photo unavailable");
      const bytes = await readBounded(source, normalizedPhotoBytes);
      photos[asset.id] = bytes.toString("base64");
    }
    const response = await fetch(new URL("/v1/render", process.env.VIDEO_DEPTH_URL), {
      method: "POST",
      headers: { authorization: `Bearer ${process.env.VIDEO_DEPTH_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ project, photos }),
      redirect: "error",
      signal: AbortSignal.timeout(75_000),
    });
    if (response.status === 429) {
      await finish({ renderState: "queued" });
      return;
    }
    if (!response.ok || response.headers.get("content-type") !== "video/mp4") throw new Error("Render unavailable");
    const buffer = await readBounded(response, maxOutputBytes);
    const url = await scratchUpload(userId, buffer, "photo-video.mp4", "video/mp4");
    await finish({ renderState: "ready", output: { url, size: buffer.length, revision } });
  } catch {
    log.warn({ projectId: id }, "Photo video render failed");
    await finish({ renderState: "failed" });
  }
}

async function readBounded(response: Response, maxBytes: number) {
  if (!response.body) throw new Error("Response has no media");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error("Response exceeds media size limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
}

export async function runPhotoVideoQueue(id?: string) {
  if (!photoVideoEnabled()) return;
  const claimed = await claimPhotoVideo(id);
  if (claimed) await renderProject(claimed.record, claimed.claim);
}

export async function photoVideoAttachment(userId: string, id: string, revision: number) {
  const result = await readPhotoVideo(userId, id);
  if (!result.video || result.revision !== revision) throw new ConflictError("Open the finished version of the video.");
  return {
    id,
    type: "video" as const,
    url: result.video.url,
    filename: "photo-video.mp4",
    contentType: "video/mp4",
    size: result.video.size,
    durationSec: result.durationSec,
  };
}
