import { randomUUID } from "node:crypto";

import { z } from "zod";

import { lockUserForQuota } from "@/lib/billing/subscriptions";
import { mediaAccess } from "@/lib/media-library/service";
import { LinkError } from "@/lib/partner/protocol";
import { prisma } from "@/lib/prisma";
import { lockWorkspace } from "@/lib/workspaces/access";

import { albumOwner, checkAlbum } from "./albums";
import { assets, checkVideos } from "./assets";
import { prepare } from "./delivery";
import {
  batchSchema,
  configSchema,
  queueSchema,
  nextSlot,
  type startSchema,
  validateSlots,
  type Batch,
  type Config,
} from "./plan";
import { delivered } from "./receipts";
import {
  captions,
  exclusions,
  filterPhotos,
  inventory,
  originals,
  pick,
  reservations,
  reserve,
  targets,
} from "./sources";
import { fitCut } from "./video";

import type { MediaSeries } from "@prisma/client";

const minute = 60_000;
const day = 1440 * minute;
type Queue = z.infer<typeof queueSchema>;

// Keep failed dates for manual retry. A render still in flight should only
// delay its own date, never the rest of the reviewed lineup.
function pending(queue: Queue) {
  const ready = queue.filter((item) => !item.error);
  return {
    queue,
    claim: null,
    status: ready.length > 0 ? "active" : "failed",
    error: queue.find((item) => item.error)?.error ?? null,
    nextAt: new Date(ready.length > 0 ? Math.min(...ready.map((item) => item.retryAt ?? Date.now())) : Date.now()),
  };
}
function dueIndex(queue: Queue, claimedAt: number) {
  return queue.findIndex((item) => !item.error && (!item.retryAt || item.retryAt <= claimedAt));
}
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
export async function destinations(userId: string, config: Config, rows: Batch[]) {
  const accounts = await targets(userId, config.workspaceId);
  if (
    config.action === "review" &&
    !(await prisma.teamMember.count({ where: { workspaceId: config.workspaceId!, approver: true } }))
  )
    throw new LinkError("Choose an approver in team settings first.");
  const all = [...rows, ...(config.repeat ? [config.repeat] : [])];
  if (config.accountIds && all.some((row) => row.accountId !== config.accountIds?.[0]))
    throw new LinkError("Check your selected accounts.");
  return all.flatMap((row) =>
    (config.accountIds ?? [row.accountId]).map((accountId) => {
      const match = accounts.find((a) => a.id === accountId);
      if (!match) throw new LinkError("Choose a connected account in this workspace.");
      if (match.platform === "youtube" && row.format !== "video") throw new LinkError("Choose video for YouTube.");
      return { id: match.id, profile: match.platformAccountId, platform: match.platform };
    }),
  );
}
export async function start(userId: string, input: z.infer<typeof startSchema>) {
  const { requestKey, config, rows, name } = input;
  const scope = config.scoped ? config.workspaceId : undefined;
  const replay = await prisma.mediaSeries.findUnique({ where: { userId_requestKey: { userId, requestKey } } });
  if (replay && replay.workspaceId !== config.workspaceId) throw new LinkError("Invalid request.", 409);
  if (replay) return replay.id;
  try {
    validateSlots(rows, config, Date.now());
  } catch {
    throw new LinkError("Check your time zone and use increasing future dates.");
  }
  if (config.albumId) checkAlbum(await inventory(userId, { albumId: config.albumId }, scope), input.albumVersion, rows);
  const profiles = await destinations(userId, config, rows);
  const videos = rows.filter((row) => row.format === "video");
  if (videos.length > 0) await checkVideos(userId, videos);
  const ids = rows.flatMap((r) => r.assetIds);
  await originals(userId, [...new Set(ids)], scope);
  const list = config.repeat ? await inventory(userId, config.repeat, scope) : null;
  const skip = list ? await exclusions(userId, list, scope) : new Set<string>();
  return prisma.$transaction(async (tx) => {
    await lockUserForQuota(tx, userId);
    const previous = await tx.mediaSeries.findUnique({ where: { userId_requestKey: { userId, requestKey } } });
    if (previous) return previous.id;
    if (
      (await tx.mediaSeries.count({ where: { userId, status: { notIn: ["cancelled", "done", "discarded"] } } })) >= 20
    )
      throw new LinkError("Finish or stop a series first.", 429);
    const used = list
      ? reserve(list, ids, new Set([...skip, ...(await reservations(userId, tx, scope))]))
      : [...new Set(ids)];
    if (config.albumId) {
      if (!input.revision) throw new LinkError("Save the album before starting.");
      const updated = await tx.seriesAlbum.updateMany({
        where: { ...albumOwner(userId, config.workspaceId), albumId: config.albumId, revision: input.revision },
        data: { revision: { increment: 1 } },
      });
      if (!updated.count) throw new LinkError("The series changed. Reload it before starting.", 409);
    }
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

export async function control(
  userId: string,
  id: string,
  action: "pause" | "resume" | "cancel",
  workspaceId?: string | null,
) {
  const from =
    action === "pause"
      ? ["active", "waiting"]
      : action === "resume"
        ? ["paused", "failed", "waiting"]
        : ["paused", "active", "waiting", "failed"];
  const previous =
    action === "resume"
      ? await prisma.mediaSeries.findFirst({
          where: { id, userId, workspaceId, status: { in: from } },
          select: { queue: true, updatedAt: true },
        })
      : null;
  if (action === "resume" && !previous) throw new LinkError("Refresh the series list.", 409);
  const change = await prisma.mediaSeries.updateMany({
    where: { id, userId, workspaceId, status: { in: from }, updatedAt: previous?.updatedAt },
    data: {
      ...(previous && {
        queue: queueSchema.parse(previous.queue).map(({ row, generate, day }) => ({ row, generate, day })),
      }),
      status: action === "resume" ? "active" : action === "pause" ? "paused" : "cancelled",
      claim: null,
      nextAt: new Date(),
      error: null,
    },
  });
  if (!change.count) throw new LinkError("Refresh the series list.", 409);
}

async function processClaim(plan: MediaSeries, claim: string, claimedAt: number) {
  const { id, userId, lastSlot } = plan;
  const where = { id, claim, status: "active" };
  const config = configSchema.parse(plan.config);
  const { repeat } = config;
  const scope = config.scoped ? config.workspaceId : undefined;
  await mediaAccess(userId);
  const queue = queueSchema.parse(plan.queue);
  const list = repeat ? await inventory(userId, repeat, scope) : null;
  const skip = list ? await exclusions(userId, list, scope) : new Set<string>();
  if (queue.length === 0 && repeat && list && lastSlot) {
    const at = following(lastSlot, repeat);
    if (at.getTime() > Date.now() + day) {
      await prisma.mediaSeries.updateMany({ where, data: { nextAt: new Date(at.getTime() - day), claim: null } });
      return;
    }
    const matches = await filterPhotos(userId, repeat, list, scope);
    const reserved = await prisma.$transaction(async (tx) => {
      await lockUserForQuota(tx, userId);
      const exclude = new Set([...skip, ...(await reservations(userId, tx, scope))]);
      const [ids] = pick(matches, repeat, exclude, 1);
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
        row: batchSchema.parse({
          ...repeat,
          cut: repeat.cut ? fitCut(repeat.cut, ids.length) : undefined,
          assetIds: ids,
          at: at.toISOString(),
        }),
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
  const index = dueIndex(queue, claimedAt);
  if (index < 0) {
    await prisma.mediaSeries.updateMany({ where, data: pending(queue) });
    return;
  }
  const current = queue[index];
  const { row } = current;
  if (list) reserve(list, row.assetIds, skip);
  const available = await destinations(userId, config, [row]);
  const selected = available.slice(0, config.accountIds?.length ?? 1);
  const { profiles } = z
    .object({ profiles: z.array(z.object({ id: z.string(), profile: z.string(), platform: z.string() })) })
    .parse(plan.config);
  if (
    selected.some(
      (destination) =>
        !profiles.some(
          (p) => p.id === destination.id && p.profile === destination.profile && p.platform === destination.platform,
        ),
    )
  )
    throw new LinkError("The destination changed. Create a new series.");
  if (config.action !== "draft" && Date.parse(row.at) <= Date.now())
    throw new LinkError("Planned time has passed. Stop this series and choose a new time.");
  const files = await originals(userId, row.assetIds, scope);
  if (current.generate && repeat) {
    const result = await captions(userId, config.workspaceId, [row], repeat.brief, scope);
    row.caption = z.string().trim().min(1).max(5000).parse(result.captions[0]);
    current.generate = false;
    const saved = await prisma.mediaSeries.updateMany({ where, data: { queue } });
    if (!saved.count) return;
  }
  async function progress(prepared: number) {
    current.prepared = prepared;
    const updated = await prisma.mediaSeries.updateMany({ where, data: { queue } });
    if (!updated.count) throw new LinkError("Series preparation was stopped.");
  }
  const track = current.day !== undefined && row.format === "photos";
  if (track) await progress(0);
  const media = await assets(
    userId,
    row,
    selected.map((account) => account.platform),
    scope,
    { originals: files, progress: track ? progress : undefined },
  );
  if (!media) {
    current.retryAt = Date.now() + 15_000;
    await prisma.mediaSeries.updateMany({ where, data: pending(queue) });
    return;
  }
  const sent = delivered(plan.config);
  const receipt = sent.find((s) => s.day === current.day);
  const deliver = await prepare(userId, plan.name, config, row, selected[0].platform, media, selected, receipt);
  const slot = new Date(row.at);
  const latest = lastSlot && lastSlot > slot ? lastSlot : slot;
  queue.splice(index, 1);
  const next =
    queue.length > 0
      ? pending(queue)
      : {
          queue,
          claim: null,
          error: null,
          status: repeat ? "active" : "done",
          nextAt: repeat ? new Date(following(latest, repeat).getTime() - day) : new Date(),
        };
  await prisma.$transaction(
    async (tx) => {
      // Workspace deletion locks the workspace before cascading to its rules.
      if (config.workspaceId) await lockWorkspace(tx, config.workspaceId);
      // Compare-and-swap before delivery. A paused or reclaimed worker cannot commit a post.
      const changed = await tx.mediaSeries.updateMany({
        where,
        data: { ...next, lastSlot: latest },
      });
      if (!changed.count) return;
      for (const destination of [...selected].sort((a, b) => a.id.localeCompare(b.id))) {
        const [account] = await tx.$queryRaw<
          { profile: string }[]
        >`SELECT "platformAccountId" as profile FROM "connected_account" WHERE id=${destination.id} FOR SHARE`;
        if (account?.profile !== destination.profile) throw new LinkError("The destination changed.");
      }
      const output = await deliver(tx);
      if (config.action !== "draft" && slot.getTime() <= Date.now())
        throw new LinkError("Planned time has passed. Choose a new time.");
      const record = { ...output, seriesId: id, slot, assetIds: row.assetIds };
      if (receipt) {
        const updated = await tx.mediaSeriesOutput.updateMany({
          where: { seriesId: id, postId: receipt.postId },
          data: record,
        });
        if (updated.count !== 1) throw new LinkError("Post history changed.");
      } else await tx.mediaSeriesOutput.create({ data: record });
      if (current.day !== undefined) {
        const { postId } = output;
        let stamp: string;
        if (config.workspaceId) {
          const post = await tx.teamPost.findUniqueOrThrow({ where: { id: postId } });
          stamp = String(post.revision);
        } else {
          const post = await tx.post.findUniqueOrThrow({ where: { id: postId } });
          stamp = post.updatedAt.toISOString();
        }
        await tx.mediaSeries.update({
          where: { id },
          data: {
            config: {
              ...config,
              profiles,
              sent: [
                ...sent.filter((s) => s.day !== current.day),
                {
                  day: current.day,
                  postId,
                  stamp,
                  row,
                  action: config.action,
                  accounts: config.accountIds ?? [row.accountId],
                },
              ],
            },
          },
        });
      }
    },
    { timeout: 120_000 },
  );
}
export async function runSeries(seriesId?: string) {
  const end = Date.now() + 40_000;
  for (let attempt = 0; attempt < 12 && Date.now() < end; attempt++) {
    const due = { id: seriesId, status: { in: ["active", "waiting"] }, nextAt: { lte: new Date(Date.now()) } };
    const plan = await prisma.mediaSeries.findFirst({ where: due, orderBy: { nextAt: "asc" } });
    if (!plan) return;
    const claim = randomUUID();
    const locked = await prisma.mediaSeries.updateMany({
      where: { ...due, id: plan.id, updatedAt: plan.updatedAt },
      data: { claim, status: "active", error: null, nextAt: new Date(Date.now() + 15 * minute) },
    });
    if (!locked.count) continue;
    const claimedAt = Date.now();
    try {
      await processClaim(plan, claim, claimedAt);
    } catch (error_) {
      const error =
        error_ instanceof LinkError
          ? error_.message
          : "Could not create this post. Check access, media and plan limits before retrying.";
      // Read back any caption or reservation persisted by this claim.
      const current = await prisma.mediaSeries.findFirst({ where: { id: plan.id, claim }, select: { queue: true } });
      if (!current) continue;
      const parsed = queueSchema.safeParse(current.queue);
      const queue = parsed.success ? parsed.data : [];
      const index = dueIndex(queue, claimedAt);
      if (index >= 0) queue[index].error = error;
      await prisma.mediaSeries.updateMany({
        where: { id: plan.id, claim },
        data: index >= 0 ? pending(queue) : { status: "failed", claim: null, error },
      });
    }
  }
}
