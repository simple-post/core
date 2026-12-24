import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

import { renderProject } from "@simple-post/video/renderer";

const MAX_REQUEST_BYTES = 39 * 1024 * 1024;
const MAX_INPUT_BYTES = 1024 * 1024;
const MAX_AUDIO_BYTES = 8 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

class RenderRequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function audioFormat(bytes) {
  if (bytes.length < 12) return;
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WAVE") return "wav";
  if (bytes.toString("ascii", 0, 3) === "ID3" || (bytes[0] === 255 && (bytes[1] & 0xe0) === 0xe0)) return "mp3";
  if (bytes.toString("ascii", 4, 8) === "ftyp") return "m4a";
}

async function readInputs(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_REQUEST_BYTES) throw new RenderRequestError(413, "Video inputs are too large.");
    chunks.push(chunk);
  }
  let input;
  try {
    input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new RenderRequestError(400, "A video project and photos are required.");
  }
  const { project, photos, audio } = input ?? {};
  const shots = project?.shots;
  if (
    !Array.isArray(shots) ||
    !shots.length ||
    shots.length > 12 ||
    shots.some((shot) => !shot || !Number.isInteger(shot.frames) || shot.frames < 15) ||
    shots.reduce((frames, shot) => frames + shot.frames, 0) > 900 ||
    !photos ||
    typeof photos !== "object" ||
    Array.isArray(photos)
  ) {
    throw new RenderRequestError(400, "Use 1–12 shots, up to 30 seconds.");
  }
  const files = Object.create(null);
  for (const id of new Set(shots.map((shot) => shot.assetId))) {
    if (
      typeof id !== "string" ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(id) ||
      !Object.hasOwn(photos, id) ||
      typeof photos[id] !== "string"
    ) {
      throw new RenderRequestError(400, "Every shot must have a photo.");
    }
    const photo = Buffer.from(photos[id], "base64");
    if (photo.length > MAX_INPUT_BYTES || photo[0] !== 255 || photo[1] !== 216 || photo[2] !== 255) {
      throw new RenderRequestError(415, "Render inputs must be normalized JPEGs.");
    }
    files[id] = { bytes: photo, extension: "jpg" };
  }
  for (const id of new Set([project.music?.assetId, project.voiceover?.assetId].filter((id) => id !== undefined))) {
    if (
      typeof id !== "string" ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(id) ||
      Object.hasOwn(files, id) ||
      !audio ||
      !Object.hasOwn(audio, id) ||
      typeof audio[id] !== "string"
    ) {
      throw new RenderRequestError(400, "Every audio track must have its own audio source.");
    }
    const bytes = Buffer.from(audio[id], "base64");
    const extension = audioFormat(bytes);
    if (!extension || bytes.length > MAX_AUDIO_BYTES)
      throw new RenderRequestError(415, "Use MP3, WAV or M4A audio up to 8 MB.");
    files[id] = { bytes, extension };
  }
  return { project, files };
}

export function createRenderHandler(directory, render = renderProject, ensureLama) {
  let busy = false;
  return async (request, response) => {
    if (busy) {
      response.writeHead(429, { "Retry-After": "2" }).end();
      return;
    }
    busy = true;
    let work;
    try {
      const { project, files } = await readInputs(request);
      work = await mkdtemp(join(directory, "render-"));
      const root = join(work, "cache");
      await mkdir(root);
      for (const [id, { bytes, extension }] of Object.entries(files)) {
        const path = join(work, `asset-${id}.${extension}`);
        await writeFile(path, bytes, { mode: 0o600 });
        files[id] = path;
      }
      if (project.shots.some((shot) => shot.lama === true && shot.direction !== "still")) await ensureLama();
      const result = await render(project, { files, profile: "export", root, parallaxEngine: "cpu" });
      const { size } = await stat(result.output);
      if (size > MAX_OUTPUT_BYTES) throw new RenderRequestError(413, "The exported video is too large.");
      response.writeHead(200, {
        "Content-Type": "video/mp4",
        "Content-Length": size,
        "X-Content-Type-Options": "nosniff",
      });
      await pipeline(createReadStream(result.output), response);
    } catch (error) {
      if (!response.headersSent) {
        const status = error instanceof RenderRequestError ? error.status : 422;
        response.writeHead(status, { "Content-Type": "application/json" }).end(
          JSON.stringify({
            error: status === 422 ? "Could not render this project." : error.message,
          }),
        );
      }
    } finally {
      try {
        if (work) await rm(work, { recursive: true, force: true });
      } finally {
        busy = false;
      }
    }
  };
}
