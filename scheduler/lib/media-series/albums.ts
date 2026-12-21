import { z } from "zod";

import { seriesRpc } from "@/lib/media-library/service";
import { LinkError } from "@/lib/partner/protocol";
import { prisma } from "@/lib/prisma";

import { settingsSchema, nextSlot, type Inventory, type Batch } from "./plan";
import { inventory, originals } from "./sources";

const id = z.string().min(1).max(128);
const album = { albumId: id, version: z.int().nonnegative() };
const groups = z.array(z.array(id).min(1).max(10)).min(1).max(12);
export const albumRequests = [
  z.object({
    action: z.literal("create"),
    requestKey: z.uuid(),
    name: z.string().trim().min(1).max(80),
    groups,
    settings: settingsSchema,
  }),
  z.object({ action: z.literal("lineup"), ...album }),
  z.object({ action: z.literal("save"), ...album, revision: z.int().nonnegative(), settings: settingsSchema }),
  z.object({
    action: z.literal("replace"),
    ...album,
    sectionId: id,
    assetIds: z
      .array(id)
      .min(1)
      .max(10)
      .refine((ids) => new Set(ids).size === ids.length),
  }),
  z.object({ action: z.literal("regroup"), ...album, groups }),
] as const;
type AlbumCommand = z.infer<(typeof albumRequests)[number]>;
export function checkAlbum(list: Inventory, version?: number, rows?: Batch[]) {
  if (!list.series || list.version !== version)
    throw new LinkError("The album changed. Refresh and review it again.", 409);
  if (!rows) return;
  const same = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
  if (
    !list.complete ||
    rows.length !== list.sections.length ||
    rows.some(
      (r, i) =>
        !same(
          r.assetIds,
          list.sections[i].photos.map((p) => p.id),
        ),
    )
  )
    throw new LinkError("Review all sections again. Each post needs 1–10 ready photos.", 409);
}
export function albumOwner(userId: string, workspaceId: string | null) {
  return { userId: workspaceId ? null : userId, workspaceId };
}
export async function albumCommand(userId: string, workspaceId: string | null, input: AlbumCommand) {
  const owner = albumOwner(userId, workspaceId);
  if (input.action === "save" || input.action === "create") {
    try {
      nextSlot(input.settings.first, 1, input.settings.zone);
    } catch {
      throw new LinkError("Choose a valid time zone.");
    }
  }
  if (input.action === "create") {
    const { galleryId } = z
      .object({ galleryId: id })
      .parse(
        await seriesRpc(
          userId,
          { action: "createSeriesAlbum", title: input.name, requestKey: input.requestKey, groups: input.groups },
          workspaceId,
        ),
      );
    await prisma.seriesAlbum.createMany({
      data: [{ ...owner, albumId: galleryId, settings: input.settings }],
      skipDuplicates: true,
    });
    return { galleryId };
  }
  const { albumId, version } = input;
  const list = await inventory(userId, { albumId }, workspaceId);
  checkAlbum(list, version);
  if (input.action === "replace") {
    if (!list.sections.some((section) => section.id === input.sectionId))
      throw new LinkError("The post changed. Open the series again.", 409);
    return seriesRpc(userId, { ...input, action: "replaceSeriesPhotos" }, workspaceId);
  }
  if (input.action === "regroup") return seriesRpc(userId, { ...input, action: "regroupSeries" }, workspaceId);
  if (input.action === "save") {
    const where = { ...owner, albumId, revision: input.revision };
    const result =
      input.revision === 0
        ? await prisma.seriesAlbum.createMany({
            data: [{ ...owner, albumId, settings: input.settings }],
            skipDuplicates: true,
          })
        : await prisma.seriesAlbum.updateMany({
            where,
            data: { settings: input.settings, revision: { increment: 1 } },
          });
    if (!result.count) throw new LinkError("Someone changed this series. Reload it before saving.", 409);
    return { revision: input.revision + 1 };
  }
  const draft = await prisma.seriesAlbum.findFirst({ where: { albumId, ...owner } });
  const ids = list.sections.flatMap((s) => s.photos.map((p) => p.id));
  const items = ids.length <= 120 ? await originals(userId, ids, workspaceId) : [];
  return {
    draft,
    sections: list.sections.map((s) => ({ id: s.id, ids: s.photos.map((p) => p.id) })),
    complete: list.complete,
    items,
  };
}
