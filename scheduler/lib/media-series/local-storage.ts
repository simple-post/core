import { randomUUID } from "node:crypto";
import { mkdir, writeFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { LinkError } from "@/lib/partner/protocol";

// Opt-in development storage for a single local fixture user. Keep local
// filesystem paths and the source of bytes out of API requests and responses.
export function localSeriesStorage(userId: string) {
  if (process.env.NODE_ENV !== "development" || !userId || process.env.LOCAL_SERIES_USER !== userId) return;
  const root = process.env.LOCAL_SERIES_DIR ?? "";
  const base = process.env.S3_STORAGE_BASE_URL;
  const source = process.env.LOCAL_PREVIEW_ENDPOINT;
  const loopback = /^http:\/\/127\.0\.0\.1:\d+$/;
  if (!root || !nodePath.isAbsolute(root) || !base || !loopback.test(base) || !source || !loopback.test(source))
    throw new LinkError("Local series storage is not configured. Restart the test app.");
  const prefix = base + "/uploads/" + userId + "/";
  function resolve(url: string) {
    if (!url.startsWith(prefix)) return;
    const name = url.slice(prefix.length);
    if (/^\d+-[a-f0-9-]{36}\.(?:jpg|jpeg|webp|png)$/.test(name)) return nodePath.join(root, name);
  }
  return {
    resolve,
    async save(data: Buffer, key: string) {
      const url = base + "/" + key;
      const path = resolve(url);
      if (!path) throw new LinkError("Invalid local series file.");
      await mkdir(root, { recursive: true, mode: 0o700 });
      await writeFile(path, data, { flag: "wx", mode: 0o600 });
      return url;
    },
    async withSource<T>(signed: string, work: (path: string) => Promise<T>) {
      // Only a server-resolved album record can reach this adapter. The
      // fixture bridge accepts known opaque keys only and never follows redirects.
      const url = new URL(signed);
      const key = url.pathname.split("/").pop();
      if (url.origin !== source || !key || !/^[a-f0-9]{48}$/.test(key))
        throw new LinkError("This photo is missing from the local test album.");
      const photo = await fetch(source + "/" + key, {
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(30_000),
      });
      if (!photo.ok || !photo.headers.get("content-type")?.startsWith("image/"))
        throw new LinkError("The local photo preview is unavailable. Restart the preview service and retry.");
      const path = nodePath.join(tmpdir(), randomUUID() + ".image");
      await writeFile(path, Buffer.from(await photo.arrayBuffer()), { flag: "wx", mode: 0o600 });
      try {
        return await work(path);
      } finally {
        await unlink(path).catch(() => undefined);
      }
    },
  };
}
