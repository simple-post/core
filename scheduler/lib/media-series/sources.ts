import { randomInt } from "node:crypto";

import type { Shelf } from "@/components/media-library/client";
import { lockUserForQuota } from "@/lib/billing/subscriptions";
import { hasFeature } from "@/lib/features";
import { library, seriesRpc } from "@/lib/media-library/service";
import { mediaUsage } from "@/lib/media-library/usage";
import { LinkError } from "@/lib/partner/protocol";
import { hasPhotoVideoAccess } from "@/lib/photo-video/access";
import { prisma } from "@/lib/prisma";
import { authorize, membership } from "@/lib/workspaces/access";
import { workspaceConnections } from "@/lib/workspaces/connections";

import { chooseBatches, configSchema, queueSchema, type Batch, type Inventory, type Source, type Space } from "./plan";

export async function targets(userId: string, workspaceId: string | null) {
  const scope = await workspaceConnections(userId, workspaceId);
  if (workspaceId) authorize(await membership(prisma, workspaceId, userId), "edit");
  return prisma.connectedAccount.findMany({
    where: { userId: scope.userId, workspaceId },
    select: { id: true, platform: true, displayName: true, username: true, platformAccountId: true },
    orderBy: { id: "asc" },
  });
}

export async function setup(userId: string, workspaceId: string | null = null) {
  const choices = await targets(userId, workspaceId);
  const spaces: Space[] = [
    {
      id: workspaceId,
      name: workspaceId ? "Team" : "Personal",
      accounts: choices.map((a) => ({
        id: a.id,
        platform: a.platform,
        label: a.displayName || a.username || a.platformAccountId,
      })),
    },
  ];
  return {
    spaces,
    video: await hasPhotoVideoAccess(userId),
    fitting: await hasFeature(userId, "IMAGE_FITTING"),
    series: await summaries(userId, workspaceId),
  };
}
export async function summaries(userId: string, workspaceId: string | null = null, runId?: string) {
  const plans = await prisma.mediaSeries.findMany({
    where: { userId, workspaceId, id: runId, status: { not: "discarded" } },
    orderBy: { updatedAt: "desc" },
    select: {
      id: true,
      name: true,
      status: true,
      error: true,
      nextAt: true,
      lastSlot: true,
      workspaceId: true,
      config: true,
      queue: true,
      _count: { select: { outputs: true } },
      outputs: { select: { postId: true, slot: true }, orderBy: { slot: "desc" }, take: 31 },
    },
  });
  // Completing generation does not mean the posts have been published. Use
  // actual deliveries so moving or deleting a scheduled post updates the rail.
  const ids = plans.filter((p) => p.status === "done").flatMap((p) => p.outputs.map((o) => o.postId));
  const draftIds = plans
    .filter((p) => p.status === "done" && configSchema.parse(p.config).action === "draft")
    .flatMap((p) => p.outputs.map((o) => o.postId));
  const drafts =
    draftIds.length === 0
      ? []
      : workspaceId
        ? await prisma.teamPost.findMany({
            where: { workspaceId, id: { in: draftIds }, state: { kind: "draft" } },
            select: { id: true },
          })
        : await prisma.post.findMany({
            where: { userId, id: { in: draftIds }, status: "draft" },
            select: { id: true },
          });
  const editable = new Set(drafts.map((d) => d.id));
  const pending = { in: ["scheduled", "pending"] };
  const open =
    ids.length === 0
      ? []
      : workspaceId
        ? await prisma.teamPost.findMany({
            where: {
              workspaceId,
              id: { in: ids },
              OR: [{ state: { kind: "review" } }, { reviews: { some: { deliveries: { some: { status: pending } } } } }],
            },
            select: { id: true },
          })
        : await prisma.post.findMany({ where: { userId, id: { in: ids }, status: pending }, select: { id: true } });
  const inFlight = new Set(open.map((post) => post.id));
  return plans.map(({ config, queue, _count, ...rest }) => {
    const parsed = configSchema.parse(config);
    return {
      ...rest,
      hasDrafts: rest.outputs.some((o) => editable.has(o.postId)),
      inFlight: rest.status === "done" && rest.outputs.some((o) => inFlight.has(o.postId)),
      pending: queueSchema.parse(queue).map((item) => ({
        slot: item.row.at,
        error: item.error,
        ...(item.day === undefined ? {} : { day: item.day + 1, video: item.row.format === "video" }),
      })),
      brief: parsed.brief,
      albumId: parsed.albumId,
      count: _count.outputs,
      repeat: !!parsed.repeat,
      action: parsed.action,
    };
  });
}
export async function inventory(userId: string, source: Pick<Source, "albumId" | "sectionId">, scope?: string | null) {
  return (await seriesRpc(
    userId,
    {
      action: "albumOrder",
      albumId: source.albumId,
      sectionId: source.sectionId,
    },
    scope,
  )) as Inventory;
}
export async function filterPhotos(userId: string, source: Source, list: Inventory, scope?: string | null) {
  if (!source.query) return list;
  const result = (await library(
    userId,
    { action: "discover", mode: "search", query: source.query, albumId: source.albumId },
    scope,
  )) as {
    ids: string[];
  };
  const matches = new Set(result.ids);
  return {
    sections: list.sections.map((section) => ({ ...section, photos: section.photos.filter((p) => matches.has(p.id)) })),
  };
}

export async function exclusions(userId: string, list: Inventory, scope?: string | null) {
  const { counts } = await mediaUsage(userId, undefined, scope);
  const keys = new Set(Object.keys(counts));
  for (const section of list.sections) for (const p of section.photos) if (keys.has(p.id)) keys.add(p.key);
  return keys;
}
export async function reservations(
  userId: string,
  db: Pick<typeof prisma, "mediaSeries"> = prisma,
  scope?: string | null,
) {
  const other = await db.mediaSeries.findMany({
    where: { userId, workspaceId: scope, status: { not: "cancelled" } },
    select: { used: true },
  });
  const used = new Set(other.flatMap((p) => p.used));
  const completed = await db.mediaSeries.findMany({
    where: { userId, workspaceId: scope, status: "cancelled" },
    select: { outputs: { select: { assetIds: true } } },
  });
  for (const item of completed) for (const out of item.outputs) for (const id of out.assetIds) used.add(id);
  return used;
}
export function reserve(list: Inventory, ids: string[], skip: Set<string>) {
  const photos = new Map(list.sections.flatMap((s) => s.photos.map((p) => [p.id, p.key] as const)));
  const used = new Set<string>();
  for (const id of ids) {
    const key = photos.get(id);
    if (!key || skip.has(id) || skip.has(key) || used.has(id) || used.has(key))
      throw new LinkError("The selection changed or includes a photo already used. Refresh the preview.", 409);
    used.add(id);
    used.add(key);
  }
  return [...used];
}
export function pick(list: Inventory, source: Source, skip: Set<string>, limit: number, keepRemainder = false) {
  return chooseBatches(list, source, skip, limit, () => randomInt(0x1_00_00_00) / 0x1_00_00_00, keepRemainder);
}
export async function originals(userId: string, assetIds: string[], scope?: string | null) {
  const items: Shelf["items"] = [];
  for (let i = 0; i < assetIds.length; i += 100) {
    const page = (await library(userId, { action: "list", assetIds: assetIds.slice(i, i + 100) }, scope)) as Shelf;
    items.push(...page.items);
  }
  if (
    assetIds.some(
      (id) =>
        !items.some(
          (item) =>
            item.id === id &&
            item.status === "ready" &&
            ["image/jpeg", "image/png", "image/webp"].includes(item.mimeType),
        ),
    )
  )
    throw new LinkError("Choose ready JPEG, PNG or WebP photos.", 409);
  return items;
}
export async function captions(
  userId: string,
  workspaceId: string | null,
  rows: Batch[],
  brief: string,
  scope?: string | null,
) {
  const accounts = await targets(userId, workspaceId);
  const groups = rows.map(({ accountId, assetIds }) => {
    const account = accounts.find((a) => a.id === accountId);
    if (!account) throw new LinkError("Choose a connected account.");
    return { assetIds, platform: account.platform };
  });
  await consumeAssistantQuota(userId, groups.length);
  const captions: string[] = [];
  for (let i = 0; i < groups.length; i += 12) {
    const result = (await seriesRpc(
      userId,
      { action: "draftCaptions", groups: groups.slice(i, i + 12), brief },
      scope,
    )) as { captions: string[] };
    captions.push(...result.captions);
  }
  return { captions };
}

export async function consumeAssistantQuota(userId: string, count: number) {
  await prisma.$transaction(async (tx) => {
    await lockUserForQuota(tx, userId);
    const day = new Date(Date.now() - 86_400_000);
    await tx.mediaCaptionRequest.deleteMany({ where: { userId, createdAt: { lt: day } } });
    const usage = await tx.mediaCaptionRequest.aggregate({ where: { userId }, _sum: { count: true } });
    if ((usage._sum.count ?? 0) + count > 100)
      throw new LinkError("Daily limit of 100 assistant requests reached.", 429);
    await tx.mediaCaptionRequest.create({ data: { userId, count: count } });
  });
}
