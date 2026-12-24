import { NotFoundError } from "@/lib/utils/errors";

const previewChunkBytes = 256 * 1024;

// Callers verify ownership and project or editor membership before reading from managed storage.
export async function readPreviewChunk(
  url: string,
  offset: number,
  maxBytes: number,
  accepts: (type: string) => boolean,
) {
  const response = await fetch(url, {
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
    !accepts(type) ||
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

export async function readBounded(response: Request | Response, maxBytes: number) {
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
