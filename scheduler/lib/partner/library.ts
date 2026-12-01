import { MediaFileSchema } from "@simple-post/sdk";
import { z } from "zod";

import { ingestPostMedia } from "@/lib/media-ingestion";
import { queueStorageDeletion } from "@/lib/utils/storage-lifecycle";

import { outboundKey } from "./connection";
import { prisma } from "./local";
import { LinkError, peerRequest } from "./protocol";
async function read(userId: string, path: string) {
  const key = await outboundKey(userId);
  const res = await peerRequest("/api/partner/v1/" + path, { headers: { Authorization: "Bearer " + key } });
  if (!res.ok)
    throw new LinkError(
      res.status === 401
        ? "The Simple Photo key was revoked. Reconnect in settings."
        : "Could not read the selected library media.",
      res.status,
    );
  return res.json();
}
export const libraryQuery = z.object({
  q: z.string().max(200).optional(),
  galleryId: z.string().max(128).optional(),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export async function browseLibrary(userId: string, kind: "assets" | "galleries", query: z.input<typeof libraryQuery>) {
  const values = libraryQuery.parse(query);
  const params = new URLSearchParams(
    Object.entries(values)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => [k, String(v)]),
  );
  return read(userId, kind + "?" + params);
}
export async function importAsset(userId: string, id: string) {
  const file = MediaFileSchema.parse(await read(userId, "assets/" + encodeURIComponent(id)));
  const result = await ingestPostMedia(
    userId,
    { media: [file] },
    {
      onUploaded: async (url) => {
        await prisma.$transaction((tx) => queueStorageDeletion(tx, userId, url));
      },
    },
  );
  return result.media[0];
}
