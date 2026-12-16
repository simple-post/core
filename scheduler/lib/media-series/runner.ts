import { randomUUID } from "node:crypto";

import { z } from "zod";

import { lockUserForQuota } from "@/lib/billing/subscriptions";
import { mediaAccess } from "@/lib/media-library/service";
import { LinkError } from "@/lib/partner/protocol";
import { prisma } from "@/lib/prisma";
import { lockWorkspace } from "@/lib/workspaces/access";

import { assets } from "./assets";
import { prepare } from "./delivery";
import { batchSchema, configSchema, nextSlot, type startSchema, validateSlots, type Batch, type Config } from "./plan";
import { captions, exclusions, inventory, originals, pick, reservations, reserve, targets } from "./sources";

import type { MediaSeries } from "@prisma/client";

const minute = 60_000;
const day = 1440 * minute;
const queueSchema = z.array(z.object({ row: batchSchema, generate: z.boolean() }));
function following(last: Date, rule: NonNullable<Config["repeat"]>) {
  let at = last.toISOString();
  // Skip missed dates while paused. Never catch up by publishing immediately.
  const delta = Math.floor((Date.now() - last.getTime()) / day / rule.days);
  if (delta > 1) at = nextSlot(at, (delta - 1) * rule.days, rule.zone);
  do {
    at = nextSlot(at, rule.days, rule.zone);
  } while (Date.parse(at) <= Date.now() + 30 * minute);
  return new Date(at);
}
async function destinations(userId: string, config: Config, rows: Batch[]) {
  const accounts = await targets(userId, config.workspaceId);
  if (
    config.action === "review" &&
    !(await prisma.teamMember.count({ where: { workspaceId: config.workspaceId!, approver: true } }))
  )
    throw new LinkError("Choose an approver in team settings first.");
  return [...rows, ...(config.repeat ? [config.repeat] : [])].map((row) => {
    const match = accounts.find((a) => a.id === row.accountId);
    if (!match) throw new LinkError("Choose a connected account in this workspace.");
    if (match.platform === "youtube" && row.format !== "video") throw new LinkError("Choose video for YouTube.");
    return { id: match.id, profile: match.platformAccountId, platform: match.platform };
  });
}
export async function start(userId: string, input: z.infer<typeof startSchema>) {
  const { requestKey, config, rows, name } = input;
  const replay = await prisma.mediaSeries.findUnique({ where: { userId_requestKey: { userId, requestKey } } });
  if (replay) return replay.id;
  try {
    validateSlots(rows, config, Date.now());
  } catch {
    throw new LinkError("Check your time zone and use increasing future dates.");
  }
  const profiles = await destinations(userId, config, rows);
  const ids = rows.flatMap((r) => r.assetIds);
  await originals(userId, [...new Set(ids)]);
  const list = config.repeat ? await inventory(userId, config.repeat) : null;
  const skip = list ? await exclusions(userId, list) : new Set<string>();
  return prisma.$transaction(async (tx) => {
    await lockUserForQuota(tx, userId);
    const previous = await tx.mediaSeries.findUnique({ where: { userId_requestKey: { userId, requestKey } } });
    if (previous) return previous.id;
    if ((await tx.mediaSeries.count({ where: { userId, status: { notIn: ["cancelled", "done"] } } })) >= 20)
      throw new LinkError("Finish or stop a series first.", 429);
    const used = list ? reserve(list, ids, new Set([...skip, ...(await reservations(userId, tx))])) : [...new Set(ids)];
    const plan = await tx.mediaSeries.create({
      data: {
        requestKey,
        name,
        userId,
        workspaceId: config.workspaceId,
        config: { ...config, profiles },
        queue: rows.map((row) => ({ row, generate: false })),
        used,
        nextAt: new Date(),
      },
    });
    return plan.id;
  });
}

export async function control(userId: string, id: string, action: "pause" | "resume" | "cancel") {
  const from =
    action === "pause"
      ? ["active", "waiting"]
      : action === "resume"
        ? ["paused", "failed", "waiting"]
        : ["paused", "active", "waiting", "failed"];
  const change = await prisma.mediaSeries.updateMany({
    where: { id, userId, status: { in: from } },
    data: {
      status: action === "resume" ? "active" : action === "pause" ? "paused" : "cancelled",
      claim: null,
      nextAt: new Date(),
      error: null,
    },
  });
  if (!change.count) throw new LinkError("Refresh the series list.", 409);
}

async function processClaim(plan: MediaSeries, claim: string) {
  const { id, userId, lastSlot } = plan;
  const where = { id, claim, status: "active" };
  const config = configSchema.parse(plan.config);
  const { repeat } = config;
  await mediaAccess(userId);
  const queue = queueSchema.parse(plan.queue);
  const list = repeat ? await inventory(userId, repeat) : null;
  const skip = list ? await exclusions(userId, list) : new Set<string>();
  if (queue.length === 0 && repeat && list && lastSlot) {
    const at = following(lastSlot, repeat);
    if (at.getTime() > Date.now() + day) {
      await prisma.mediaSeries.updateMany({ where, data: { nextAt: new Date(at.getTime() - day), claim: null } });
      return;
    }
    const reserved = await prisma.$transaction(async (tx) => {
      await lockUserForQuota(tx, userId);
      const exclude = new Set([...skip, ...(await reservations(userId, tx))]);
      const [ids] = pick(list, repeat, exclude, 1);
      if (!ids) {
        await tx.mediaSeries.updateMany({
          where,
          data: {
            status: "waiting",
            nextAt: new Date(Date.now() + 360 * minute),
            claim: null,
            error: "Waiting for more unused photos. Add a full batch or check again later.",
          },
        });
        return false;
      }
      if (ids.length > 10 || (repeat.format === "video" && ids.length < 2))
        throw new LinkError("A section needs 1–10 photos, or 2–10 for video. Adjust the section and retry.");
      queue.push({
        row: batchSchema.parse({ ...repeat, assetIds: ids, at: at.toISOString() }),
        generate: repeat.generate,
      });
      const saved = await tx.mediaSeries.updateMany({
        where,
        data: { queue, used: { push: reserve(list, ids, exclude) } },
      });
      return saved.count === 1;
    });
    if (!reserved) return;
  }
  const current = queue[0];
  const { row } = current;
  if (list) reserve(list, row.assetIds, skip);
  const [destination] = await destinations(userId, config, [row]);
  const { profiles } = z
    .object({ profiles: z.array(z.object({ id: z.string(), profile: z.string(), platform: z.string() })) })
    .parse(plan.config);
  if (
    !profiles.some(
      (p) => p.id === destination.id && p.profile === destination.profile && p.platform === destination.platform,
    )
  )
    throw new LinkError("The destination changed. Create a new series.");
  if (config.action !== "draft" && Date.parse(row.at) <= Date.now())
    throw new LinkError("Planned time has passed. Stop this series and choose a new time.");
  await originals(userId, row.assetIds);
  if (current.generate && repeat) {
    const result = await captions(userId, config.workspaceId, [row], repeat.brief);
    row.caption = z.string().trim().min(1).max(5000).parse(result.captions[0]);
    current.generate = false;
    const saved = await prisma.mediaSeries.updateMany({ where, data: { queue } });
    if (!saved.count) return;
  }
  const media = await assets(userId, row);
  if (!media) {
    await prisma.mediaSeries.updateMany({ where, data: { claim: null, nextAt: new Date(Date.now() + minute) } });
    return;
  }
  const deliver = await prepare(userId, plan.name, config, row, destination.platform, media);
  const slot = new Date(row.at);
  const more = queue.length > 1;
  const nextAt = more || !repeat ? new Date() : new Date(following(slot, repeat).getTime() - day);
  await prisma.$transaction(
    async (tx) => {
      // Workspace deletion locks the workspace before cascading to its rules.
      if (config.workspaceId) await lockWorkspace(tx, config.workspaceId);
      // Compare-and-swap before delivery. A paused or reclaimed worker cannot commit a post.
      const changed = await tx.mediaSeries.updateMany({
        where,
        data: {
          queue: queue.slice(1),
          lastSlot: slot,
          nextAt,
          claim: null,
          status: more || repeat ? "active" : "done",
        },
      });
      if (!changed.count) return;
      const [account] = await tx.$queryRaw<
        { profile: string }[]
      >`SELECT "platformAccountId" as profile FROM "connected_account" WHERE id=${destination.id} FOR SHARE`;
      if (account?.profile !== destination.profile) throw new LinkError("The destination changed.");
      const output = await deliver(tx);
      if (config.action !== "draft" && slot.getTime() <= Date.now())
        throw new LinkError("Planned time has passed. Choose a new time.");
      await tx.mediaSeriesOutput.create({ data: { ...output, seriesId: id, slot, assetIds: row.assetIds } });
    },
    { timeout: 120_000 },
  );
}
export async function runSeries(seriesId?: string) {
  const end = Date.now() + 40_000;
  for (let attempt = 0; attempt < 12 && Date.now() < end; attempt++) {
    const due = { id: seriesId, status: { in: ["active", "waiting"] }, nextAt: { lte: new Date() } };
    const plan = await prisma.mediaSeries.findFirst({ where: due, orderBy: { nextAt: "asc" } });
    if (!plan) return;
    const claim = randomUUID();
    const locked = await prisma.mediaSeries.updateMany({
      where: { ...due, id: plan.id, updatedAt: plan.updatedAt },
      data: { claim, status: "active", error: null, nextAt: new Date(Date.now() + 15 * minute) },
    });
    if (!locked.count) continue;
    try {
      await processClaim(plan, claim);
    } catch (error_) {
      const error =
        error_ instanceof LinkError
          ? error_.message
          : "Could not create this post. Check access, media and plan limits before retrying.";
      await prisma.mediaSeries.updateMany({
        where: { id: plan.id, claim },
        data: { status: "failed", claim: null, error },
      });
    }
  }
}
