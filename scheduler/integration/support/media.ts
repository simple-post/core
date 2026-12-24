/**
 * Fakes for the external I/O behind the media, partner and photo-video MCP
 * tools: S3-compatible storage, the Simple Photo media RPC and partner API, and
 * the video worker. Everything on the SimplePost side runs for real.
 *
 * Call `installMediaFakes()` in `beforeAll`. It spies on the module object that
 * the shared `sdkModule()` mock produces, so the four standard `jest.mock`
 * lines stay unchanged in test files.
 */
import { createHmac, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import sharp from "sharp";

import type { Readable } from "node:stream";

export const STORAGE = "https://media.example.invalid";
export const PHOTO = "https://photo.example.invalid";
export const WORKER = "https://worker.example.invalid";
export const MEDIA_SECRET = "m".repeat(32);
export const LINK_SECRET = "l".repeat(32);

type Stored = { bytes: Buffer; type: string };
/** Objects served by fake storage and the fake Simple Photo file host, keyed by URL without query. */
export const objects = new Map<string, Stored>();
export let png: Buffer = Buffer.alloc(0);

const strip = (url: string) => url.split("?")[0];

// ---------------------------------------------------------------------------
// Simple Photo media library (signed /api/post-media RPC)
// ---------------------------------------------------------------------------

type Asset = { id: string; name: string; mimeType: string; status: string; url: string; description: string };
type Section = { id: string; title: string; assetIds: string[] };
type Album = { id: string; name: string; version: number; unsorted: boolean; sections: Section[] };
type Library = {
  albums: Map<string, Album>;
  assets: Map<string, Asset>;
  uploads: Map<string, { albumId?: string; sectionId?: string; filename: string; mimeType: string; done?: string }>;
  keys: Map<string, string>;
  jobs: Map<string, { albumId: string; sections: { title: string; assetIds: string[] }[] }>;
  undo: Map<string, Section[]>;
};
export type RpcCall = { subject: string; tier: string; action: string; partnerKey?: string };

let counter = 0;
const next = (kind: string) => `ph-${kind}-${++counter}`;
const libraries = new Map<string, Library>();
/** Every verified media RPC, in order. */
export const rpcCalls: RpcCall[] = [];

class Refusal extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function libraryFor(subject: string) {
  let library = libraries.get(subject);
  if (!library) {
    const unsorted: Album = { id: next("unsorted"), name: "Unsorted", version: 1, unsorted: true, sections: [] };
    unsorted.sections.push({ id: next("section"), title: "Unsorted", assetIds: [] });
    library = {
      albums: new Map([[unsorted.id, unsorted]]),
      assets: new Map(),
      uploads: new Map(),
      keys: new Map(),
      jobs: new Map(),
      undo: new Map(),
    };
    libraries.set(subject, library);
  }
  return library;
}

/** Seeds ready photos directly into a subject's album (the album is created when missing). */
export function seedAlbum(subject: string, name: string, photos: { name: string; description?: string }[]) {
  const library = libraryFor(subject);
  const album: Album = { id: next("album"), name, version: 1, unsorted: false, sections: [] };
  album.sections.push({ id: next("section"), title: "Photos", assetIds: [] });
  library.albums.set(album.id, album);
  for (const photo of photos) {
    const asset = addAsset(library, photo.name, "image/png", "ready", photo.description ?? "");
    album.sections[0].assetIds.push(asset.id);
  }
  return album;
}
export const albumOf = (subject: string, albumId: string) => libraryFor(subject).albums.get(albumId);

function addAsset(library: Library, name: string, mimeType: string, status: string, description = "") {
  const id = next("asset");
  const url = `${PHOTO}/files/${id}.png`;
  objects.set(url, { bytes: png, type: "image/png" });
  const asset = { id, name, mimeType, status, url, description };
  library.assets.set(id, asset);
  return asset;
}

const albumView = (album: Album) => ({
  id: album.id,
  name: album.name,
  version: album.version,
  unsorted: album.unsorted,
  sections: album.sections.map((s) => ({ id: s.id, title: s.title, _count: { sectionAssets: s.assetIds.length } })),
});
function itemView(library: Library, asset: Asset) {
  const memberships = [...library.albums.values()].flatMap((album) =>
    album.sections.flatMap((s) =>
      s.assetIds.includes(asset.id)
        ? [{ albumId: album.id, sectionId: s.id, order: s.assetIds.indexOf(asset.id) }]
        : [],
    ),
  );
  return {
    id: asset.id,
    name: asset.name,
    mimeType: asset.mimeType,
    status: asset.status,
    description: asset.description,
    url: asset.url + "?signed=1",
    analysis: asset.description ? { description: asset.description, status: "ready" } : null,
    memberships,
  };
}
function findAlbum(library: Library, id: unknown, version?: unknown) {
  const album = typeof id === "string" ? library.albums.get(id) : undefined;
  if (!album) throw new Refusal(404, "Album not found.");
  if (version !== undefined && version !== album.version)
    throw new Refusal(409, "The album changed. Refresh and try again.");
  return album;
}
function findAssets(library: Library, ids: unknown) {
  const list = Array.isArray(ids) ? (ids as string[]) : [];
  if (list.some((id) => !library.assets.has(id))) throw new Refusal(404, "Media not found.");
  return list;
}
const albumAssets = (album: Album) => album.sections.flatMap((s) => s.assetIds);

function runMedia(library: Library, input: Record<string, unknown>): unknown {
  switch (input.action) {
    case "list": {
      const offset = Number(input.offset ?? 0);
      let ids = [...library.assets.keys()];
      if (input.albumId !== undefined) ids = albumAssets(findAlbum(library, input.albumId));
      if (input.assetIds !== undefined) ids = findAssets(library, input.assetIds);
      const page = ids.slice(offset, offset + 100);
      return {
        albums: [...library.albums.values()].map((album) => albumView(album)),
        items: page.map((id) => itemView(library, library.assets.get(id)!)),
        total: ids.length,
        nextOffset: offset + 100 < ids.length ? offset + 100 : null,
      };
    }
    case "createAlbum": {
      const key = String(input.requestKey);
      const existing = library.keys.get("album:" + key);
      if (existing) return { album: albumView(library.albums.get(existing)!) };
      const album: Album = { id: next("album"), name: String(input.title), version: 1, unsorted: false, sections: [] };
      album.sections.push({ id: next("section"), title: "Photos", assetIds: [] });
      library.albums.set(album.id, album);
      library.keys.set("album:" + key, album.id);
      return { album: albumView(album) };
    }
    case "prepare": {
      const file = input.file as { filename: string; mimeType: string; requestKey: string };
      if (input.albumId !== undefined) findAlbum(library, input.albumId);
      const existing = library.keys.get("upload:" + file.requestKey);
      const uploadId = existing ?? next("upload");
      if (!existing) {
        library.keys.set("upload:" + file.requestKey, uploadId);
        library.uploads.set(uploadId, {
          albumId: input.albumId as string | undefined,
          sectionId: input.sectionId as string | undefined,
          filename: file.filename,
          mimeType: file.mimeType,
        });
      }
      return { uploadId, url: `${PHOTO}/uploads/${uploadId}`, headers: { "content-type": file.mimeType } };
    }
    case "complete": {
      const upload = library.uploads.get(String(input.uploadId));
      if (!upload) throw new Refusal(404, "Upload not found.");
      if (!upload.done) {
        const asset = addAsset(library, upload.filename, upload.mimeType, "processing");
        upload.done = asset.id;
        const album = upload.albumId
          ? library.albums.get(upload.albumId)!
          : [...library.albums.values()].find((a) => a.unsorted)!;
        const section = album.sections.find((s) => s.id === upload.sectionId) ?? album.sections[0];
        section.assetIds.push(asset.id);
        album.version++;
      }
      return { asset: { id: upload.done, status: library.assets.get(upload.done)!.status } };
    }
    case "file": {
      const album = findAlbum(library, input.albumId, input.version);
      const ids = findAssets(library, input.assetIds);
      if (input.from !== undefined) {
        const from = findAlbum(library, input.from, input.fromVersion);
        for (const s of from.sections) s.assetIds = s.assetIds.filter((id) => !ids.includes(id));
        from.version++;
      }
      const section = album.sections.find((s) => s.id === input.sectionId) ?? album.sections[0];
      section.assetIds.push(...ids.filter((id) => !albumAssets(album).includes(id)));
      album.version++;
      return { version: album.version };
    }
    case "remove": {
      const album = findAlbum(library, input.albumId, input.version);
      const ids = findAssets(library, input.assetIds);
      for (const s of album.sections) s.assetIds = s.assetIds.filter((id) => !ids.includes(id));
      album.version++;
      return { version: album.version };
    }
    case "rename": {
      const album = findAlbum(library, input.albumId, input.version);
      album.name = String(input.title);
      album.version++;
      return { version: album.version };
    }
    case "sort": {
      const album = findAlbum(library, input.albumId);
      const ids = albumAssets(album);
      const jobId = next("job");
      library.jobs.set(jobId, {
        albumId: album.id,
        sections: [
          { title: "First half", assetIds: ids.slice(0, Math.ceil(ids.length / 2)) },
          { title: "Second half", assetIds: ids.slice(Math.ceil(ids.length / 2)) },
        ],
      });
      return { jobId, status: "running" };
    }
    case "preview": {
      const job = library.jobs.get(String(input.jobId));
      if (!job || job.albumId !== input.albumId) throw new Refusal(404, "Sort not found.");
      return { status: "ready", sections: job.sections };
    }
    case "apply": {
      const album = findAlbum(library, input.albumId, input.version);
      const job = library.jobs.get(String(input.jobId));
      if (!job || job.albumId !== album.id) throw new Refusal(404, "Sort not found.");
      library.undo.set(album.id, album.sections);
      album.sections = job.sections.map((s) => ({ id: next("section"), title: s.title, assetIds: [...s.assetIds] }));
      album.version++;
      return { version: album.version };
    }
    case "undo": {
      const album = findAlbum(library, input.albumId, input.version);
      const previous = library.undo.get(album.id);
      if (!previous) throw new Refusal(409, "Nothing to undo.");
      library.undo.delete(album.id);
      album.sections = previous;
      album.version++;
      return { version: album.version };
    }
    case "export": {
      const [id] = findAssets(library, [input.assetId]);
      const asset = library.assets.get(id)!;
      return { id, url: asset.url, type: "image", filename: asset.name, size: png.length, contentType: "image/png" };
    }
    case "albumOrder": {
      const album = findAlbum(library, input.albumId);
      return {
        sections: album.sections.map((s) => ({ id: s.id, photos: s.assetIds.map((id) => ({ id, key: id })) })),
      };
    }
    case "discover": {
      const album = findAlbum(library, input.albumId);
      const query = String(input.query).toLowerCase();
      return {
        ids: albumAssets(album).filter((id) => library.assets.get(id)!.description.toLowerCase().includes(query)),
      };
    }
    default: {
      throw new Refusal(400, "Unsupported media action.");
    }
  }
}

function mediaRpc(body: string, headers: Headers) {
  const signature = createHmac("sha256", MEDIA_SECRET)
    .update("simplephoto/media/v1/" + body)
    .digest("hex");
  if (headers.get("x-media-signature") !== signature) return json({ error: "Bad signature." }, 401);
  const { subject, tier, input } = JSON.parse(body) as {
    subject: string;
    tier: string;
    input: Record<string, unknown>;
  };
  const partnerKey = headers.get("authorization")?.replace(/^Bearer /, "") || undefined;
  rpcCalls.push({ subject, tier, action: String(input.action), partnerKey });
  try {
    return json(runMedia(libraryFor(subject), input));
  } catch (error) {
    if (error instanceof Refusal) return json({ error: error.message }, error.status);
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Simple Photo partner API (/api/partner/v1, bearer key from the connection)
// ---------------------------------------------------------------------------

type PartnerAccount = { assets: { id: string; filename: string }[]; galleries: { id: string; title: string }[] };
const partnerAccounts = new Map<string, PartnerAccount>();
/** Registers the content a Simple Photo account exposes to a SimplePost connection key. */
export function partnerAccount(key: string, account: PartnerAccount) {
  partnerAccounts.set(key, account);
  for (const asset of account.assets)
    objects.set(`${PHOTO}/partner-files/${asset.id}.png`, { bytes: png, type: "image/png" });
}
export const partnerKeyCalls: string[] = [];

function partnerApi(url: URL, headers: Headers) {
  const key = headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
  partnerKeyCalls.push(key);
  const account = partnerAccounts.get(key);
  if (!account) return json({ error: "Unauthorized" }, 401);
  const rest = url.pathname.slice("/api/partner/v1/".length);
  const offset = Number(url.searchParams.get("offset") ?? 0);
  const limit = Number(url.searchParams.get("limit") ?? 25);
  const q = url.searchParams.get("q")?.toLowerCase();
  if (rest === "assets") {
    const items = account.assets.filter((a) => !q || a.filename.toLowerCase().includes(q));
    return json({ items: items.slice(offset, offset + limit), total: items.length });
  }
  if (rest === "galleries") return json({ items: account.galleries.slice(offset, offset + limit) });
  const match = rest.match(/^assets\/(.+)$/);
  const asset = match && account.assets.find((a) => a.id === decodeURIComponent(match[1]));
  if (!asset) return json({ error: "Photo not found." }, 404);
  return json({
    id: asset.id,
    url: `${PHOTO}/partner-files/${asset.id}.png`,
    type: "image",
    filename: asset.filename,
    size: png.length,
    contentType: "image/png",
  });
}

// ---------------------------------------------------------------------------
// Video worker (depth, render, voiceover)
// ---------------------------------------------------------------------------

export const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypmp42"), Buffer.alloc(64, 1)]);
/** A 1-second 24 kHz mono 16-bit WAV, the shape the voiceover worker returns. */
export const WAV = (() => {
  const data = Buffer.alloc(48_000);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(24_000, 24);
  header.writeUInt32LE(48_000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
})();

function worker(method: string, url: URL, headers: Headers) {
  if (headers.get("authorization") !== "Bearer worker-token") return new Response(null, { status: 401 });
  if (url.pathname === "/v1/depth")
    return new Response(new Uint8Array(png), { headers: { "content-type": "image/png" } });
  if (url.pathname === "/v1/render")
    return new Response(new Uint8Array(MP4), { headers: { "content-type": "video/mp4" } });
  if (url.pathname === "/v1/voiceover")
    return method === "GET"
      ? new Response(null, { status: 204 })
      : new Response(new Uint8Array(WAV), { headers: { "content-type": "audio/wav" } });
  return new Response(null, { status: 404 });
}

// ---------------------------------------------------------------------------
// Storage and fetch
// ---------------------------------------------------------------------------

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

function serveObject(method: string, url: string, headers: Headers) {
  const stored = objects.get(strip(url));
  if (!stored) return new Response(null, { status: 404 });
  const range = headers.get("range")?.match(/^bytes=(\d+)-(\d+)$/);
  const base = { "content-type": stored.type, "content-length": String(stored.bytes.length) };
  if (method === "HEAD") return new Response(null, { headers: base });
  if (!range) return new Response(new Uint8Array(stored.bytes), { headers: base });
  const start = Number(range[1]);
  const end = Math.min(Number(range[2]), stored.bytes.length - 1);
  return new Response(new Uint8Array(stored.bytes.subarray(start, end + 1)), {
    status: 206,
    headers: { "content-type": stored.type, "content-range": `bytes ${start}-${end}/${stored.bytes.length}` },
  });
}

/** Every outbound request as "METHOD url". */
export const fetchCalls: string[] = [];

async function fakeFetch(input: string | URL | Request, init: RequestInit = {}) {
  const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const method = (init.method ?? "GET").toUpperCase();
  const headers = new Headers(init.headers);
  fetchCalls.push(`${method} ${href}`);
  const url = new URL(href);
  if (url.origin === STORAGE) return serveObject(method, href, headers);
  if (url.origin === WORKER) return worker(method, url, headers);
  if (url.origin === PHOTO && url.pathname === "/api/post-media") return mediaRpc(String(init.body), headers);
  if (url.origin === PHOTO && url.pathname.startsWith("/api/partner/v1/")) return partnerApi(url, headers);
  throw new TypeError(`Unexpected outbound fetch in integration test: ${method} ${href}`);
}

async function readStream(stream: Readable) {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks);
}

/**
 * Points storage, Simple Photo and the video worker at in-memory fakes. Returns
 * a restore function for `afterAll`.
 */
export async function installMediaFakes() {
  png = await sharp({ create: { width: 64, height: 48, channels: 3, background: "#3366aa" } })
    .png()
    .toBuffer();
  const env = { ...process.env };
  Object.assign(process.env, {
    S3_STORAGE_BASE_URL: STORAGE,
    PARTNER_APP_ORIGIN: PHOTO,
    POST_MEDIA_SECRET: MEDIA_SECRET,
    PARTNER_LINK_SECRET: LINK_SECRET,
    VIDEO_DEPTH_URL: WORKER,
    VIDEO_DEPTH_TOKEN: "worker-token",
  });
  // The SDK module object is the shared mock, so spies reach every importer.
  const sdk = jest.requireMock<Record<string, unknown>>("@simple-post/sdk");
  const store = (key: string, bytes: Buffer, type: string) => {
    objects.set(`${STORAGE}/${key}`, { bytes, type });
    return `${STORAGE}/${key}`;
  };
  const spies = [
    jest.spyOn(globalThis, "fetch").mockImplementation(fakeFetch as typeof fetch),
    jest
      .spyOn(sdk as { uploadFromBuffer: (...args: unknown[]) => Promise<string> }, "uploadFromBuffer")
      .mockImplementation(async (bytes, key, type) => store(String(key), Buffer.from(bytes as Buffer), String(type))),
    jest.spyOn(sdk as { S3MediaUploader: new () => unknown }, "S3MediaUploader").mockImplementation(
      () =>
        ({
          uploadStream: async (stream: Readable, key: string, type: string) =>
            store(key, await readStream(stream), type),
        }) as never,
    ),
    jest
      .spyOn(sdk as { getPresignedUploadUrl: (...args: unknown[]) => Promise<unknown> }, "getPresignedUploadUrl")
      .mockImplementation(async (key) => ({
        uploadUrl: `${STORAGE}/${String(key)}?x-signature=fake`,
        publicUrl: `${STORAGE}/${String(key)}`,
      })),
    jest
      .spyOn(sdk as { deleteFromStorage: (...args: unknown[]) => Promise<void> }, "deleteFromStorage")
      .mockResolvedValue(undefined),
    jest
      .spyOn(sdk as { downloadToTempFile: (...args: unknown[]) => Promise<string> }, "downloadToTempFile")
      .mockImplementation(async (url) => {
        fetchCalls.push(`DOWNLOAD ${String(url)}`);
        const stored = objects.get(strip(String(url)));
        if (!stored) throw Object.assign(new Error("Not found"), { response: { status: 404 } });
        const file = path.join(os.tmpdir(), `integration-${randomUUID()}`);
        await writeFile(file, stored.bytes);
        return file;
      }),
  ];
  return () => {
    for (const spy of spies) spy.mockRestore();
    process.env = env;
  };
}

/** Parses the JSON text payload that media and partner tools return. */
export function textJson<T = Record<string, unknown>>(result: { content?: { text?: string }[] }): T {
  return JSON.parse(result.content?.[0]?.text ?? "null") as T;
}
