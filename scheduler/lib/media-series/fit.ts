import { randomUUID } from "node:crypto";
import { readFile, stat, unlink } from "node:fs/promises";

import { fitImage, mapPlatformName } from "@simple-post/sdk";
import sharp from "sharp";

import type { Batch } from "./plan";

// Work on a private temporary file, before post ingestion imposes the
// inspection limit. Originals and their Photo gallery memberships never change.
export async function fitSeriesPhoto(
  path: string,
  platforms: string[],
  crop: Batch["crop"],
  mediaCount: number,
  video = false,
) {
  const image = sharp(path, { limitInputPixels: 100_000_000, failOn: "warning" });
  const meta = await image.metadata();
  if (!["jpeg", "png", "webp"].includes(meta.format)) throw new Error("Choose JPEG, PNG or WebP photos.");
  const size = await stat(path);
  const instagram = platforms.some((p) => mapPlatformName(p) === "instagram");
  const edge = video ? 1600 : instagram ? 2160 : 4096;
  const normalize =
    (instagram && (Math.max(meta.width, meta.height) > edge || size.size > 2_000_000)) ||
    video ||
    crop !== "original" ||
    size.size > 32 * 1024 * 1024 ||
    meta.width * meta.height > 40_000_000;
  const prepared = normalize ? path + "-" + randomUUID() + ".jpg" : path;
  try {
    if (normalize) {
      const frame =
        crop === "original" || video
          ? { width: edge, height: edge, fit: "inside" as const, withoutEnlargement: true }
          : { width: 1080, height: crop === "square" ? 1080 : 1350, fit: "cover" as const };
      await image.rotate().resize(frame).flatten({ background: "white" }).jpeg({ quality: 90 }).toFile(prepared);
    }
    const fitted = video
      ? undefined
      : await fitImage(
          { path: prepared },
          [...new Set(platforms.map((platform) => mapPlatformName(platform)))],
          "crop",
          { mediaCount },
        );
    const format = fitted || normalize ? "jpeg" : meta.format;
    return {
      bytes: fitted?.bytes ?? (await readFile(prepared)),
      contentType: "image/" + format,
      filename: "series." + (format === "jpeg" ? "jpg" : format),
    };
  } finally {
    if (normalize) await unlink(prepared).catch(() => undefined);
  }
}
