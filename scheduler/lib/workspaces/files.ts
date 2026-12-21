import { open } from "node:fs/promises";
import { Readable } from "node:stream";

import { detectMediaType, MAX_INSPECTABLE_IMAGE_BYTES } from "@simple-post/sdk/media-types";

import { requireBigBang } from "@/lib/features";
import { serverMessage } from "@/lib/i18n/server";
import { API_UPLOAD_MAX_BYTES } from "@/lib/media-limits";
import { prisma } from "@/lib/prisma";
import { BadRequestError, NotFoundError } from "@/lib/utils/errors";

import { authorize, lockWorkspace, membership, type Tx } from "./access";

import type { Actor } from "./contracts";

const CHUNK_BYTES = 4 * 1024 * 1024;
const fileSelect = { id: true, filename: true, mime: true, size: true } as const;
type StoredFile = { id: string; filename: string; mime: string; size: number; legacy: boolean };

export function mediaType(bytes: Buffer) {
  const type = detectMediaType(bytes);
  if (!type) throw new BadRequestError(serverMessage("Invalid content type"));
  return type;
}

/** Store approved-access media without buffering full-size personal uploads in memory. */
export async function saveFile(
  actor: Actor,
  workspaceId: string,
  filename: string,
  input: string | Buffer,
  maxBytes = API_UPLOAD_MAX_BYTES,
  transaction?: Tx,
) {
  const source = typeof input === "string" ? await open(input, "r") : undefined;
  try {
    const buffer = typeof input === "string" ? undefined : input;
    const stat = await source?.stat();
    const size = buffer?.length ?? stat!.size;
    if (size <= 0 || size > maxBytes)
      throw new BadRequestError(
        serverMessage("File too large. Maximum size is {{value1}} MiB", { value1: String(maxBytes / (1024 * 1024)) }),
      );
    const header = buffer ? buffer.subarray(0, 32) : Buffer.alloc(Math.min(32, size));
    if (source) await source.read(header, 0, header.length, 0);
    const mime = mediaType(header);
    if (mime === "application/pdf") {
      await requireBigBang(actor.id);
    }
    if (mime.startsWith("image/") && size > MAX_INSPECTABLE_IMAGE_BYTES)
      throw new BadRequestError(
        serverMessage("File too large. Maximum size is {{value1}} MiB", {
          value1: String(MAX_INSPECTABLE_IMAGE_BYTES / (1024 * 1024)),
        }),
      );
    const write = async (tx: Tx) => {
      await lockWorkspace(tx, workspaceId);
      authorize(await membership(tx, workspaceId, actor.id), "editPost");
      if (buffer && size <= CHUNK_BYTES)
        return tx.teamFile.create({
          data: { workspaceId, filename: filename.slice(0, 180), mime, bytes: buffer },
          select: fileSelect,
        });
      const file = await tx.teamFile.create({
        data: { workspaceId, filename: filename.slice(0, 180), mime, bytes: new Uint8Array(0), size },
        select: fileSelect,
      });
      for (let offset = 0; offset < size; offset += CHUNK_BYTES) {
        const length = Math.min(CHUNK_BYTES, size - offset);
        const bytes = buffer ? buffer.subarray(offset, offset + length) : Buffer.allocUnsafe(length);
        if (source) {
          const { bytesRead } = await source.read(bytes, 0, length, offset);
          if (bytesRead !== length) throw new BadRequestError(serverMessage("File unavailable"));
        }
        await tx.teamFileChunk.create({ data: { fileId: file.id, number: offset / CHUNK_BYTES, bytes } });
      }
      return file;
    };
    return await (transaction ? write(transaction) : prisma.$transaction(write, { timeout: 120_000 }));
  } finally {
    await source?.close();
  }
}

async function fileMetadata(file: {
  id: string;
  filename: string;
  mime: string;
  size: number | null;
}): Promise<StoredFile> {
  if (file.size !== null) return { ...file, size: file.size, legacy: false };
  const [row] = await prisma.$queryRaw<{ size: number }[]>`
    SELECT octet_length(bytes) AS size FROM "TeamFile" WHERE id = ${file.id}
  `;
  if (!row) throw new NotFoundError(serverMessage("File not found"));
  return { ...file, size: row.size, legacy: true };
}

export async function readFile(actor: Actor, workspaceId: string, id: string) {
  const file = await prisma.teamFile.findFirst({
    where: { id, workspaceId, workspace: { members: { some: { userId: actor.id } } } },
    select: fileSelect,
  });
  if (!file) throw new NotFoundError(serverMessage("File not found"));
  return fileMetadata(file);
}

export async function releaseFile(workspaceId: string, id: string) {
  const file = await prisma.teamFile.findFirstOrThrow({ where: { id, workspaceId }, select: fileSelect });
  return fileMetadata(file);
}

export function fileStream(file: StoredFile, start = 0, end = file.size): Readable {
  return Readable.from(
    (async function* () {
      if (file.legacy) {
        const { bytes } = await prisma.teamFile.findUniqueOrThrow({ where: { id: file.id }, select: { bytes: true } });
        yield bytes.subarray(start, end);
        return;
      }
      for (let number = Math.floor(start / CHUNK_BYTES); number * CHUNK_BYTES < end; number++) {
        const { bytes } = await prisma.teamFileChunk.findUniqueOrThrow({
          where: { fileId_number: { fileId: file.id, number } },
          select: { bytes: true },
        });
        const offset = number * CHUNK_BYTES;
        yield bytes.subarray(Math.max(0, start - offset), end - offset);
      }
    })(),
    { objectMode: false },
  );
}

export async function fileRange(file: StoredFile, start: number, end: number) {
  const chunks: Uint8Array[] = [];
  for await (const chunk of fileStream(file, start, end)) chunks.push(chunk);
  return Buffer.concat(chunks, end - start);
}
