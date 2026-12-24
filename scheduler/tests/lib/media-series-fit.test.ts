import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import pathUtils from "node:path";

import sharp from "sharp";

import { fitSeriesPhoto } from "@/lib/media-series/fit";

test("fits an oversized photo for X, honors a second platform's crop and never edits the original", async () => {
  const folder = await mkdtemp(pathUtils.join(tmpdir(), "series-fit-"));
  try {
    const path = pathUtils.join(folder, "original.png");
    await sharp(randomBytes(1100 * 2300 * 3), { raw: { width: 1100, height: 2300, channels: 3 } })
      .png()
      .toFile(path);
    const original = await readFile(path);
    expect(original.length).toBeGreaterThan(5 * 1024 * 1024);
    const x = await fitSeriesPhoto(path, ["twitter"], "original", 1);
    expect(x.bytes.length).toBeLessThan(5 * 1024 * 1024);
    expect(x.contentType).toBe("image/jpeg");
    const ig = await fitSeriesPhoto(path, ["instagram"], "original", 5);
    const igMeta = await sharp(ig.bytes).metadata();
    expect(Math.max(igMeta.width, igMeta.height)).toBeLessThanOrEqual(2160);
    expect(ig.bytes.length).toBeLessThan(original.length);
    const together = await fitSeriesPhoto(path, ["x", "instagram", "bluesky"], "original", 3);
    const meta = await sharp(together.bytes).metadata();
    expect(meta.width / meta.height).toBeGreaterThanOrEqual(0.8);
    expect(together.bytes.length).toBeLessThanOrEqual(2_000_000);
    const video = await fitSeriesPhoto(path, [], "original", 1, true);
    expect(video.bytes.length).toBeLessThan(8 * 1024 * 1024);
    const square = await fitSeriesPhoto(path, ["instagram"], "square", 1);
    expect(await sharp(square.bytes).metadata()).toMatchObject({ width: 1080, height: 1080 });
    expect(original.equals(await readFile(path))).toBe(true);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}, 30_000);
