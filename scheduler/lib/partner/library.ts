import { MediaFileSchema } from "@simple-post/sdk";
import { z } from "zod";

import { ingestPostMedia } from "@/lib/media-ingestion";
import { queueStorageDeletion } from "@/lib/utils/storage-lifecycle";

import { outboundKey } from "./connection";
import { prisma } from "./local";
import { LinkError, peerRequest } from "./protocol";
async function read(userId: string, path: string, signal?: AbortSignal) {
  const key = await outboundKey(userId);
  const res = await peerRequest("/api/partner/v1/" + path, { signal, headers: { Authorization: "Bearer " + key } });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new LinkError(
      res.status === 401
        ? "The Simple Photo key was revoked. Reconnect in settings."
        : typeof body?.error === "string"
          ? body.error
          : "Could not read the selected library media.",
      res.status,
    );
  }
  return res.json();
}
export const libraryQuery = z.object({
  q: z.string().max(200).optional(),
  galleryId: z.string().max(128).optional(),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export async function browseLibrary(
  userId: string,
  kind: "assets" | "galleries" | "gallery-media",
  query: z.input<typeof libraryQuery>,
) {
  const values = libraryQuery.parse(query);
  const params = new URLSearchParams(
    Object.entries(values)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => [k, String(v)]),
  );
  if (kind === "gallery-media") {
    if (!values.galleryId) throw new LinkError("Choose a gallery.");
    return read(
      userId,
      "galleries/" + encodeURIComponent(values.galleryId) + "/media?" + params,
      values.q ? AbortSignal.timeout(150_000) : undefined,
    );
  }
  return read(userId, kind + "?" + params);
}
export async function importAsset(userId: string, id: string) {
  const file = MediaFileSchema.parse(await read(userId, "assets/" + encodeURIComponent(id)));
  const result = await copyMedia(userId, [file]);
  return result[0];
}
export function copyMedia(userId: string, media: z.infer<typeof MediaFileSchema>[]) {
  return ingestPostMedia(
    userId,
    { media },
    {
      onUploaded: async (url) => {
        await prisma.$transaction((tx) => queueStorageDeletion(tx, userId, url));
      },
    },
  ).then((result) => result.media);
}
const handoffSchema = z.object({
  media: z.array(MediaFileSchema).min(1).max(35),
  message: z.string().max(100_000),
  accountIds: z.array(z.string()).max(50),
  postingMode: z.enum(["schedule", "draft", "now"]),
  scheduledFor: z.iso.datetime().optional(),
});
export async function importComposerHandoff(userId: string, id: string) {
  const { media, ...fields } = handoffSchema.parse(await read(userId, "composer-handoffs/" + encodeURIComponent(id)));
  return { ...fields, media: await copyMedia(userId, media) };
}
