import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { lockUserForQuota } from "@/lib/billing/subscriptions";
import { LinkError } from "@/lib/partner/protocol";
import { prisma } from "@/lib/prisma";

import { albumOwner } from "./albums";
import { checkVideos } from "./assets";
import { checkDays, conflict, listDays } from "./day-store";
import { dayRows } from "./days";
import { configSchema, rowsSchema } from "./plan";
import { delivered } from "./receipts";
import { destinations } from "./runner";

export async function scheduleDays(userId: string, workspaceId: string | null, id: string, revision: number) {
  const [saved] = await listDays(userId, workspaceId, id);
  if (!saved || saved.revision !== revision) conflict();
  const { plan, runId } = saved;
  const config = configSchema.safeParse({
    workspaceId,
    albumId: id,
    accountIds: plan.accountIds,
    action: plan.action,
    repeat: null,
    scoped: true,
  });
  const rows = rowsSchema.safeParse(dayRows(plan));
  if (!config.success || !rows.success)
    throw new LinkError("Choose accounts and photos for every day. Video needs at least two photos.");
  await checkDays(userId, workspaceId, plan);
  const previous = runId ? await prisma.mediaSeries.findFirst({ where: { id: runId, userId, workspaceId } }) : null;
  if (runId && (!previous || !["done", "failed"].includes(previous.status)))
    throw new LinkError("Wait for the current posts to finish preparing.", 409);
  const sent = previous ? delivered(previous.config) : [];

  if (sent.some((r) => r.day >= rows.data.length))
    throw new LinkError("Existing calendar days cannot be removed here.");
  const queue = rows.data.flatMap((row, day) => {
    const receipt = sent.find((s) => s.day === day);
    if (
      receipt &&
      isDeepStrictEqual(receipt.row, row) &&
      receipt.action === config.data.action &&
      isDeepStrictEqual(receipt.accounts, plan.accountIds)
    )
      return [];
    if (receipt && receipt.action === "schedule" && plan.action === "draft")
      throw new LinkError("Use the calendar to unschedule posts.");
    if (plan.action !== "draft" && Date.parse(row.at) <= Date.now())
      throw new LinkError("Select future times for changes.");
    return [{ day, row, generate: false }];
  });
  if (queue.length === 0) throw new LinkError("These posts are already up to date.");
  const profiles = await destinations(
    userId,
    config.data,
    queue.map((q) => q.row),
  );
  const videos = queue.map((q) => q.row).filter((r) => r.format === "video");
  if (videos.length > 0) await checkVideos(userId, videos);
  const target = runId ?? randomUUID();
  await prisma.$transaction(async (tx) => {
    await lockUserForQuota(tx, userId);
    const updated = await tx.seriesAlbum.updateMany({
      where: { albumId: id, ...albumOwner(userId, workspaceId), revision },
      data: {
        revision: { increment: 1 },
        settings: { plan, runId: target, creator: userId, ...(saved.messages && { messages: saved.messages }) },
      },
    });
    if (!updated.count) conflict();
    const data = {
      name: plan.name,
      config: { ...config.data, profiles, sent },
      queue,
      used: rows.data.flatMap((r) => r.assetIds),
      status: "active",
      error: null,
      claim: null,
      nextAt: new Date(),
    };
    if (previous) {
      const changed = await tx.mediaSeries.updateMany({
        where: { id: target, userId, workspaceId, updatedAt: previous.updatedAt },
        data,
      });
      if (!changed.count) conflict();
    } else {
      if (
        (await tx.mediaSeries.count({ where: { userId, status: { notIn: ["cancelled", "done", "discarded"] } } })) >= 20
      )
        throw new LinkError("Finish another series first.", 429);
      await tx.mediaSeries.create({ data: { ...data, id: target, userId, workspaceId, requestKey: randomUUID() } });
    }
  });
  return { ...saved, revision: revision + 1, runId: target };
}
