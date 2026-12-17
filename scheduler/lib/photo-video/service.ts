import { readFile, unlink } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";

import { Feature, Prisma, type PhotoVideoProject } from "@prisma/client";
import {
  downloadToTempFile,
  generateFileKey,
  getKeyFromUrl,
  getOwnedStorageKeyFromUrl,
  getPresignedUploadUrl,
  uploadFromBuffer,
} from "@simple-post/sdk";
import { FPS, totalFrames, type Speech, type VideoProject } from "@simple-post/video-core";
import sharp from "sharp";
import { type z } from "zod";

import { lockUserForQuota } from "@/lib/billing/subscriptions";
import { appSettings } from "@/lib/config/runtime";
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
  type assetSchema,
  changeVideoProject,
  hostedProjectSchema,
  makeVideoProject,
  normalizedPhotoBytes,
  outputSchema,
  photoBytes,
  type settingsSchema,
} from "./project";
import { generateVideoVoiceover } from "./voiceover";

const log = createLogger("photo-video");
const day = 24 * 60 * 60 * 1000;
const leaseTime = 16 * 60_000;
const renderTimeout = 15 * 60_000;
const maxOutputBytes = 64 * 1024 * 1024;
export const maxProjects = 60;
const maxRenders = 120;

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

export async function preparePhotoVideoUpload(userId: string, type: string, size: number) {
  const extension = Object.hasOwn(photoVideoUploadTypes, type) ? photoVideoUploadTypes[type] : undefined;
  if (!extension || size > photoBytes) throw new BadRequestError("Choose a supported file up to 8 MB.");
  const upload = await getPresignedUploadUrl(generateFileKey(userId, `photo-video-source.${extension}`), type, 300, {
    contentLength: size,
  });
  await prisma.$transaction((tx) => queueStorageDeletion(tx, userId, upload.publicUrl));
  return upload;
}

const soundTypes = {
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/mp4": "m4a",
};
const photoVideoUploadTypes: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  ...soundTypes,
};

async function scratchUpload(userId: string, data: Buffer, name: string, type: string) {
  const key = generateFileKey(userId, name);
  const url = await uploadFromBuffer(data, key, type, {
    timeoutMs: 20_000,
    contentDisposition: type === "video/mp4" ? 'attachment; filename="photo-video.mp4"' : undefined,
  });
  await prisma.$transaction((tx) => queueStorageDeletion(tx, userId, url));
  return url;
}

function soundType(bytes: Buffer): keyof typeof soundTypes | undefined {
  if (bytes.length < 12) return;
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WAVE") return "audio/wav";
  if (bytes.toString("ascii", 0, 3) === "ID3" || (bytes[0] === 255 && bytes[1] >> 5 === 7)) return "audio/mpeg";
  if (bytes.toString("ascii", 4, 8) === "ftyp") return "audio/mp4";
}

export async function importPhotoVideoAudio(userId: string, videoId: string, url: string) {
  await getRecord(userId, videoId);
  if (getKeyFromUrl(url) && !getOwnedStorageKeyFromUrl(url, userId)) throw new ForbiddenError();
  const file = await downloadToTempFile(url, undefined, photoBytes);
  try {
    const bytes = await readFile(file);
    const type = soundType(bytes);
    if (!type) throw new BadRequestError("Choose an MP3, WAV or M4A audio file.");
    return { publicUrl: await scratchUpload(userId, bytes, `photo-video-track.${soundTypes[type]}`, type) };
  } finally {
    await unlink(file).catch(() => undefined);
  }
}

export async function generateHostedPhotoVideoVoiceover(userId: string, projectId: string, speech: Speech) {
  await getRecord(userId, projectId);
  const { id, wav } = await generateVideoVoiceover(userId, speech, projectId);
  const url = await scratchUpload(userId, wav, "photo-video-voiceover.wav", "audio/wav");
  await prisma.videoVoiceoverGeneration.update({ where: { id }, data: { url } });
  return { id, url, name: "AI voiceover" };
}

async function ingestPhoto(userId: string, id: string, input: UploadMediaInput) {
  const inputUrl = input.url ?? input.file?.download_url;
  if (inputUrl && getKeyFromUrl(inputUrl) && !getOwnedStorageKeyFromUrl(inputUrl, userId)) {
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
  cut?: VideoProject,
) {
  const placeholderAssets = inputs.map((_, index) => ({ id: `photo-${index + 1}`, url: "", name: "" }));
  let project: VideoProject;
  try {
    project = cut ? hostedProjectSchema.parse(cut) : makeVideoProject(placeholderAssets, settings);
    if (
      cut &&
      (project.music ||
        project.voiceover ||
        project.shots.length !== inputs.length ||
        project.shots.some((shot, i) => shot.assetId !== placeholderAssets[i].id))
    )
      throw new Error("Invalid series cut");
  } catch {
    throw new BadRequestError("Set a valid shot order and timing, up to 30 seconds in total.");
  }
  const reservation = await prisma.$transaction(async (tx) => {
    await lockUserForQuota(tx, userId);
    const previous = await tx.photoVideoProject.findUnique({ where: { userId_requestKey: { userId, requestKey } } });
    if (previous) return { record: previous, existing: true };
    const recent = await tx.photoVideoProject.count({ where: { userId, expiresAt: { gt: new Date() } } });
    if (recent >= maxProjects)
      throw new ApiError("You can prepare up to " + maxProjects + " video projects in 24 hours.", 429);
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

async function loadPhoto(userId: string, url: string) {
  if (!getOwnedStorageKeyFromUrl(url, userId)) throw new ForbiddenError();
  const source = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(8000) });
  if (!source.ok || source.headers.get("content-type") !== "image/jpeg") throw new Error("Photo unavailable");
  return readBounded(source, normalizedPhotoBytes);
}

const previewChunkBytes = 256 * 1024;

export async function readPhotoVideoAsset(userId: string, id: string, assetId: string, offset: number) {
  const { assets } = await readPhotoVideo(userId, id);
  let asset = assets.find((item) => item.id === assetId);
  if (!asset) {
    // Voiceover is available for preview before its track is saved into the cut.
    const generation = await prisma.videoVoiceoverGeneration.findFirst({
      where: { id: assetId, userId, projectId: id },
      select: { url: true },
    });
    if (generation?.url) asset = { id: assetId, name: "AI voiceover", url: generation.url, kind: "audio" };
  }
  if (!asset || !getOwnedStorageKeyFromUrl(asset.url, userId)) throw new NotFoundError("Media unavailable.");
  const maxBytes = asset.kind === "audio" ? photoBytes : normalizedPhotoBytes;
  const response = await fetch(asset.url, {
    headers: { Range: `bytes=${offset}-${offset + previewChunkBytes - 1}` },
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
  const type = response.headers.get("content-type");
  const range = response.headers.get("content-range")?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
  const size = Number(range?.[3]);
  if (
    response.status !== 206 ||
    !type ||
    (asset.kind === "audio" ? !Object.hasOwn(soundTypes, type) : type !== "image/jpeg") ||
    Number(range?.[1]) !== offset ||
    !Number.isSafeInteger(size) ||
    size > maxBytes
  ) {
    await response.body?.cancel();
    throw new NotFoundError("Media unavailable.");
  }
  const bytes = await readBounded(response, previewChunkBytes);
  const next = offset + bytes.length;
  if (bytes.length === 0 || next > size || Number(range?.[2]) !== next - 1) {
    throw new NotFoundError("Media unavailable.");
  }
  return { type, base64: bytes.toString("base64"), next: next < size ? next : null };
}

export async function preparePhotoVideoDepth(userId: string, id: string, assetId: string) {
  const { assets } = await readPhotoVideo(userId, id);
  const asset = assets.find((photo) => photo.id === assetId && !photo.kind);
  if (!asset) throw new NotFoundError("Photo unavailable.");
  const photo = await loadPhoto(userId, asset.url);
  const signal = AbortSignal.timeout(25_000);
  for (;;) {
    const response = await fetch(new URL("/v1/depth", appSettings.VIDEO_DEPTH_URL), {
      method: "POST",
      headers: { authorization: `Bearer ${appSettings.VIDEO_DEPTH_TOKEN}`, "content-type": "image/jpeg" },
      body: new Uint8Array(photo),
      redirect: "error",
      signal,
    });
    if (response.status === 429) {
      await response.body?.cancel();
      await wait(1000, undefined, { signal });
      continue;
    }
    if (!response.ok || response.headers.get("content-type") !== "image/png")
      throw new ApiError("Could not prepare depth for this photo.", 503);
    const bytes = await readBounded(response, 2 * 1024 * 1024);
    return bytes.toString("base64");
  }
}

export async function updatePhotoVideo(
  userId: string,
  id: string,
  revision: number,
  settings: z.infer<typeof settingsSchema> | undefined,
  replacement: unknown,
  addedAudio: z.infer<typeof assetSchema>[] = [],
) {
  const record = await getRecord(userId, id);
  const current = view(record);
  if (current.revision !== revision)
    throw new ConflictError("The video changed. Open the latest version and try again.");
  if (current.assets.length === 0) throw new ConflictError("The project's photos are unavailable.");
  const photos = current.assets.filter((asset) => !asset.kind);
  const photoIds = new Set(photos.map(({ id }) => id));
  const audio = new Map(current.assets.filter((asset) => asset.kind === "audio").map((asset) => [asset.id, asset]));
  let project: VideoProject;
  try {
    project = settings ? changeVideoProject(current.project, settings) : hostedProjectSchema.parse(replacement);
    if (project.shots.some((shot) => !photoIds.has(shot.assetId))) throw new Error("Unknown photo");
  } catch {
    throw new BadRequestError("Use the existing project photos and a cut of up to 30 seconds.");
  }
  for (const asset of addedAudio) {
    if (audio.has(asset.id) || photoIds.has(asset.id) || !getOwnedStorageKeyFromUrl(asset.url, userId))
      throw new BadRequestError("Choose music or a voiceover uploaded to this editor.");
    const source = await fetch(asset.url, { method: "HEAD", redirect: "error", signal: AbortSignal.timeout(8000) });
    const type = source.headers.get("content-type");
    const size = Number(source.headers.get("content-length"));
    if (!source.ok || !type || !Object.hasOwn(soundTypes, type) || size <= 0 || size > photoBytes)
      throw new BadRequestError("Choose an uploaded MP3, WAV or M4A file up to 8 MB.");
    audio.set(asset.id, { ...asset, kind: "audio" });
  }
  const tracks = [];
  for (const id of new Set([project.music?.assetId, project.voiceover?.assetId].filter(Boolean))) {
    const asset = audio.get(id!);
    if (!asset) throw new BadRequestError("Choose music or a voiceover uploaded to this editor.");
    tracks.push(asset);
  }
  if (JSON.stringify(project) === JSON.stringify(current.project)) return current;
  const saved = await prisma.photoVideoProject.updateMany({
    where: { id, userId, revision },
    data: {
      project,
      assets: [...photos, ...tracks],
      revision: { increment: 1 },
      output: Prisma.DbNull,
      renderState: "draft",
      leaseUntil: null,
    },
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
      throw new ApiError("You have reached the limit of " + maxRenders + " renders in 24 hours.", 429);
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
    const audio = Object.create(null) as Record<string, string>;
    for (const asset of assets) {
      if (asset.kind === "audio") {
        if (!getOwnedStorageKeyFromUrl(asset.url, userId)) throw new ForbiddenError();
        const source = await fetch(asset.url, { redirect: "error", signal: AbortSignal.timeout(8000) });
        const type = source.headers.get("content-type");
        if (!source.ok || !type || !Object.hasOwn(soundTypes, type)) throw new Error("Audio unavailable");
        const bytes = await readBounded(source, photoBytes);
        audio[asset.id] = bytes.toString("base64");
        continue;
      }
      if (!project.shots.some(({ assetId }) => assetId === asset.id)) continue;
      const bytes = await loadPhoto(userId, asset.url);
      photos[asset.id] = bytes.toString("base64");
    }
    const response = await fetch(new URL("/v1/render", appSettings.VIDEO_DEPTH_URL), {
      method: "POST",
      headers: { authorization: `Bearer ${appSettings.VIDEO_DEPTH_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ project, photos, audio }),
      redirect: "error",
      signal: AbortSignal.timeout(renderTimeout),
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
