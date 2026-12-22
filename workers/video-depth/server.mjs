import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { speechSchema } from "@simple-post/video-core";
import { generateNarration } from "@simple-post/video/narration";
import { DEPTH_VERSION, LAMA_VERSION, installLama, preparePhotoDepth } from "@simple-post/video/renderer";

import { createRenderHandler } from "./render.mjs";

const MAX_INPUT_BYTES = 16 * 1024 * 1024;
const CACHE_TTL = 7 * 24 * 60 * 60 * 1000;
const CACHE_ENTRIES = 2000;
const mimeTypes = new Set(["image/jpeg", "image/png", "image/webp", "image/avif"]);

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
function matchesPhoto(bytes, type) {
  switch (type) {
    case "image/jpeg":
      return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    case "image/png":
      return bytes.subarray(0, 8).equals(pngSignature);
    case "image/webp":
      return bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
    case "image/avif": {
      if (bytes.length < 16 || bytes.toString("ascii", 4, 8) !== "ftyp") return false;
      const end = Math.min(bytes.readUInt32BE(0), bytes.length, 256);
      for (let offset = 8; offset + 4 <= end; offset += 4) {
        if (offset === 12) continue;
        if (["avif", "avis"].includes(bytes.toString("ascii", offset, offset + 4))) return true;
      }
      return false;
    }
  }
  return false;
}

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function photoBytes(request) {
  if (!mimeTypes.has(request.headers["content-type"]?.split(";")[0]))
    throw new RequestError(415, "Send a JPEG, PNG, WebP or AVIF photo.");
  if (Number(request.headers["content-length"]) > MAX_INPUT_BYTES) throw new RequestError(413, "Photo exceeds 16 MiB.");
  const chunks = [];
  let size = 0;
  // Leave the connection available long enough to reply with a 413.
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_INPUT_BYTES) throw new RequestError(413, "Photo exceeds 16 MiB.");
    chunks.push(chunk);
  }
  if (!size) throw new RequestError(400, "A photo is required.");
  const bytes = Buffer.concat(chunks, size);
  if (!matchesPhoto(bytes, request.headers["content-type"]?.split(";")[0]))
    throw new RequestError(415, "The photo does not match the declared format.");
  return bytes;
}

async function readSpeech(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 16_384) throw new RequestError(413, "Voiceover script is too large.");
    chunks.push(chunk);
  }
  try {
    return speechSchema.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  } catch {
    throw new RequestError(400, "Use a script of up to 2,000 characters and choose a supported voice.");
  }
}

export async function createDepthWorker({
  token,
  directory,
  estimate = preparePhotoDepth,
  provision = installLama,
  render,
  narrate = process.env.OPENAI_API_KEY?.trim()
    ? (speech, maxSeconds) => generateNarration(speech, undefined, maxSeconds)
    : undefined,
}) {
  if (!token) throw Error("Set VIDEO_DEPTH_TOKEN.");
  const expected = Buffer.from("Bearer " + token);
  const cache = join(directory, "maps");
  await mkdir(cache, { recursive: true, mode: 0o700 });
  const active = new Map();
  let installing;
  const ensureLama = () =>
    (installing ??= provision().catch((error) => {
      installing = undefined;
      throw error;
    }));
  let exporting = false;
  const renderVideo = createRenderHandler(directory, render, ensureLama);

  async function cacheResult(key, photo, lama) {
    const work = await mkdtemp(join(directory, "depth-"));
    try {
      const file = join(work, "photo");
      await writeFile(file, photo, { mode: 0o600 });
      let png;
      try {
        if (lama) await ensureLama();
        png = await estimate(file, work, undefined, lama);
      } catch {
        throw new RequestError(422, "Could not prepare depth for this photo.");
      }
      const result = join(work, "map.png");
      await writeFile(result, png, { mode: 0o600 });
      await rename(result, join(cache, key + ".png"));
      const entries = await Promise.all(
        (await readdir(cache))
          .filter((name) => /^[a-f0-9]{64}\.png$/.test(name))
          .map(async (name) => ({
            name,
            created: (await stat(join(cache, name))).mtimeMs,
          })),
      );
      entries.sort((a, b) => b.created - a.created);
      const cutoff = Date.now() - CACHE_TTL;
      await Promise.all(
        entries
          .filter((entry, index) => entry.created < cutoff || index >= CACHE_ENTRIES)
          .map((entry) => rm(join(cache, entry.name), { force: true })),
      );
      return png;
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }

  return createServer(async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    if (request.method === "GET" && request.url === "/healthz") {
      response.writeHead(204).end();
      return;
    }
    const authorization = Buffer.from(request.headers.authorization ?? "");
    if (authorization.length !== expected.length || !timingSafeEqual(authorization, expected)) {
      response.writeHead(401).end();
      return;
    }
    try {
      if (request.url === "/v1/voiceover") {
        if (!narrate) throw new RequestError(503, "AI voiceover is currently unavailable.");
        if (request.method === "GET") {
          response.writeHead(204).end();
          return;
        }
        if (request.method !== "POST") throw new RequestError(405, "Use GET or POST.");
        const maxSeconds = Number(request.headers["x-voiceover-max-seconds"]);
        if (!Number.isInteger(maxSeconds) || maxSeconds < 1 || maxSeconds > 60)
          throw new RequestError(400, "The voiceover duration limit must be between 1 and 60 seconds.");
        const tooLong = () => new RequestError(422, "Shorten the script to fit the voiceover duration limit.");
        const speech = await readSpeech(request);
        const wav = await narrate(speech, maxSeconds).catch((error) => {
          if (error instanceof RangeError) throw tooLong();
          throw new RequestError(502, "Could not generate the voiceover.");
        });
        // The narration engine returns 24 kHz mono 16-bit PCM.
        if (wav.length > 44 + 24_000 * 2 * maxSeconds) throw tooLong();
        response.writeHead(200, {
          "Content-Type": "audio/wav",
          "Content-Length": wav.length,
          "X-Content-Type-Options": "nosniff",
        }).end(wav);
        return;
      }
      if (request.method === "POST" && request.url === "/v1/render") {
        if (exporting || active.size) throw new RequestError(429, "Depth worker is busy.");
        exporting = true;
        try {
          await renderVideo(request, response);
        } finally {
          exporting = false;
        }
        return;
      }
      const lama = request.url === "/v1/layers";
      if (request.method !== "POST" || (!lama && request.url !== "/v1/depth")) throw new RequestError(404, "Unknown route.");
      const photo = await photoBytes(request);
      const key = createHash("sha256")
        .update(lama ? DEPTH_VERSION + LAMA_VERSION : DEPTH_VERSION)
        .update(photo)
        .digest("hex");
      const path = join(cache, key + ".png");
      let png;
      try {
        if (Date.now() - (await stat(path)).mtimeMs < CACHE_TTL) png = await readFile(path);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      if (!png) {
        let pending = active.get(key);
        if (!pending) {
          if (exporting || active.size) throw new RequestError(429, "Depth worker is busy.");
          pending = cacheResult(key, photo, lama).finally(() => active.delete(key));
          active.set(key, pending);
        }
        png = await pending;
      }
      response
        .writeHead(200, {
          "Content-Type": "image/png",
          "Content-Length": png.length,
          "X-Content-Type-Options": "nosniff",
        })
        .end(png);
    } catch (error) {
      const status = error instanceof RequestError ? error.status : 500;
      if (status === 429) response.setHeader("Retry-After", "1");
      response.writeHead(status, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          error: status === 500 ? "Depth preparation failed." : error.message,
        }),
      );
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const worker = await createDepthWorker({
    token: process.env.VIDEO_DEPTH_TOKEN,
    directory: resolve(process.env.VIDEO_DEPTH_CACHE ?? ".depth-cache"),
  });
  worker.listen(Number(process.env.PORT ?? 4300), process.env.VIDEO_DEPTH_BIND ?? "127.0.0.1");
}
