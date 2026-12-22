import { z } from "zod";

import { library, seriesRpc } from "@/lib/media-library/service";
import { LinkError } from "@/lib/partner/protocol";
import { prisma } from "@/lib/prisma";

import { albumOwner } from "./albums";
import { resize, distribute, dayPlan, groupsSchema, setGroups, type DayPlan, type SavedDays } from "./days";
import { draftsReady, maxDays } from "./plan";
import { consumeAssistantQuota, inventory, summaries } from "./sources";

const key = z.string().regex(/^days:[0-9a-f-]{36}$/);
const ref = { id: key, revision: z.int().nonnegative() };
export const dayRequests = [
  z.object({ action: z.literal("dayList") }),
  z.object({
    action: z.literal("daySave"),
    ...ref,
    originJob: z.string().min(1).max(128).optional(),
    seed: z.boolean().optional(),
    plan: dayPlan,
  }),
  z.object({ action: z.literal("daySchedule"), ...ref }),
  z.object({
    action: z.literal("dayAgent"),
    draft: z.object({ id: key, revision: z.int().positive() }).optional(),
    plan: dayPlan,
    focus: z.int().positive().max(maxDays),
    prompt: z.string().trim().min(1).max(2000),
    previous: z.array(z.string().max(2000)).max(12),
    allowDayRemoval: z.boolean().optional(),
  }),
  z.object({ action: z.literal("dayDelete"), id: key, revision: z.int().positive() }),
] as const;
const stored = z.object({ messages: z.array(z.string()).optional(), plan: dayPlan, runId: z.uuid().optional() });
export function conflict(): never {
  throw new LinkError("The series changed. Reopen it before making more changes.", 409);
}
export async function listDays(userId: string, workspaceId: string | null, id?: string): Promise<SavedDays[]> {
  const records = await prisma.seriesAlbum.findMany({
    where: {
      ...albumOwner(userId, workspaceId),
      settings: { path: ["creator"], equals: userId },
      albumId: id ? key.parse(id) : { startsWith: "days:" },
    },
  });
  return records.map((r) => ({ id: r.albumId, revision: r.revision, ...stored.parse(r.settings) }));
}
export async function deleteDayDraft(userId: string, workspaceId: string | null, id: string, revision: number) {
  const [draft] = await listDays(userId, workspaceId, id);
  if (!draft || draft.revision !== revision) conflict();
  const { runId } = draft;
  if (runId) {
    const [run] = await summaries(userId, workspaceId, runId);
    if (run?.albumId !== id || !draftsReady(run)) conflict();
  }
  return prisma.$transaction(async (tx) => {
    // A competing edit or schedule increments this revision in its own transaction.
    const deleted = await tx.seriesAlbum.deleteMany({
      where: {
        ...albumOwner(userId, workspaceId),
        albumId: id,
        revision,
        settings: { path: ["creator"], equals: userId },
      },
    });
    if (!deleted.count) conflict();
    if (runId) {
      // Keep output-to-file links for media usage if the standalone drafts
      // are later published. Discard captions, settings and reservations.
      const retired = await tx.mediaSeries.updateMany({
        where: {
          id: runId,
          userId,
          workspaceId,
          status: "done",
          claim: null,
          AND: [{ config: { path: ["albumId"], equals: id } }, { config: { path: ["action"], equals: "draft" } }],
        },
        data: {
          status: "discarded",
          name: "",
          used: [],
          queue: [],
          config: { workspaceId, scoped: true, action: "draft", repeat: null },
        },
      });
      if (!retired.count) conflict();
    }
    return { deleted: true };
  });
}
export async function checkDays(userId: string, workspaceId: string | null, plan: DayPlan) {
  const list = await inventory(userId, plan, workspaceId);
  const ids = new Set(list.sections.flatMap((s) => s.photos.map((p) => p.id)));
  if (list.series || plan.rows.some((r) => r.assetIds.some((id) => !ids.has(id))))
    throw new LinkError("Choose visible, ready photos from this album.", 409);
  if (workspaceId ? plan.action === "schedule" : plan.action === "review") throw new LinkError("Check your workspace.");
  try {
    new Intl.DateTimeFormat("en", { timeZone: plan.zone });
  } catch {
    throw new LinkError("Choose a valid time zone.");
  }
  return list;
}
// Import only the authenticated album turn that generated these exact groups.
// A browser cannot inject messages or attach another album's chat.
async function originatingTurn(
  userId: string,
  workspaceId: string | null,
  plan: DayPlan,
  job: string,
): Promise<[string, string]> {
  const { messages } = z
    .object({
      messages: z.array(
        z.object({
          role: z.string(),
          content: z.string(),
          matches: z.object({ jobId: z.string().nullable(), groups: groupsSchema.optional() }).optional(),
        }),
      ),
    })
    .parse(await library(userId, { action: "conversation", albumId: plan.albumId }, workspaceId));
  const index = messages.findIndex((m) => m.role === "assistant" && m.matches?.jobId === job);
  const reply = messages[index],
    request = messages[index - 1];
  if (
    !reply ||
    request?.role !== "user" ||
    JSON.stringify(reply.matches?.groups) !== JSON.stringify(plan.rows.map((r) => r.assetIds))
  )
    throw new LinkError("The original selection has changed. Open the latest reply in this album.", 409);
  return [request.content, reply.content];
}

export async function saveDays(
  userId: string,
  workspaceId: string | null,
  { id, revision, plan, seed, originJob }: SavedDays & { seed?: boolean; originJob?: string },
  turn?: [string, string],
) {
  key.parse(id);
  const [prior] = await listDays(userId, workspaceId, id);
  if ((prior?.revision ?? 0) !== revision || (prior && prior.plan.albumId !== plan.albumId)) conflict();
  const source = await checkDays(userId, workspaceId, plan);
  if (prior?.runId && plan.rows.length < prior.plan.rows.length)
    throw new LinkError("Remove scheduled posts in the calendar.");
  if (seed && !prior && plan.rows.length === 3 && plan.rows.every((r) => r.assetIds.length === 0)) {
    const keys = new Set<string>();
    const picks: string[] = [];
    for (const p of source.sections.flatMap((s) => s.photos)) {
      if (keys.has(p.key)) continue;
      keys.add(p.key);
      picks.push(p.id);
      if (picks.length === 9) break;
    }
    plan = setGroups(plan, distribute(picks));
  }
  if (originJob) {
    if (prior || seed || turn) conflict();
    turn = await originatingTurn(userId, workspaceId, plan, originJob);
  }
  const messages = turn ? [...(prior?.messages ?? []), ...turn] : prior?.messages;
  const settings = {
    creator: userId,
    plan,
    ...(messages && { messages }),
    ...(prior?.runId && { runId: prior.runId }),
  };
  const saved = prior
    ? await prisma.seriesAlbum.updateMany({
        where: { ...albumOwner(userId, workspaceId), albumId: id, revision },
        data: { revision: { increment: 1 }, settings },
      })
    : await prisma.seriesAlbum.createMany({
        data: [{ ...albumOwner(userId, workspaceId), albumId: id, settings }],
        skipDuplicates: true,
      });
  if (!saved.count) conflict();
  return { id, revision: revision + 1, plan, messages, runId: prior?.runId };
}
export async function dayAgent(userId: string, workspaceId: string | null, input: z.infer<(typeof dayRequests)[3]>) {
  const { plan, focus, prompt, draft } = input;
  const [saved] = draft ? await listDays(userId, workspaceId, draft.id) : [];
  if (draft && (!saved || saved.revision !== draft.revision || saved.plan.albumId !== plan.albumId)) conflict();
  const previous = saved ? (saved.messages ?? []).slice(-12).map((m) => m.slice(0, 2000)) : input.previous;
  const allowDayRemoval = saved?.runId ? false : input.allowDayRemoval;
  await consumeAssistantQuota(userId, 1);
  const result = z
    .object({
      answer: z.string(),
      groups: groupsSchema,
      sourceDays: z.array(z.int().min(1).max(maxDays)).max(maxDays).optional(),
    })
    .parse(
      await seriesRpc(
        userId,
        {
          action: "selectDays",
          allowDayRemoval,
          albumId: plan.albumId,
          size: plan.size,
          groups: plan.rows.map((r) => r.assetIds),
          focus,
          prompt,
          previous,
        },
        workspaceId,
      ),
    );
  const { sourceDays, groups } = result;
  if (allowDayRemoval === false && (sourceDays || groups.length < plan.rows.length))
    throw new LinkError("Existing post days cannot be removed here.");
  // A deleted middle day must not transfer its date, caption or video to the next day.
  let base = resize(plan, groups.length);
  if (sourceDays) {
    if (sourceDays.length !== groups.length || sourceDays.some((d, i) => i > 0 && d <= sourceDays[i - 1]))
      throw new LinkError("Check the selected days.");
    const original = resize(plan, Math.max(...sourceDays));
    base = { ...plan, rows: sourceDays.map((d) => original.rows[d - 1]) };
  }
  const next = setGroups(base, groups);
  if (draft) {
    // Commit the response and its selections as one revision, even for text-only replies.
    const updated = await saveDays(userId, workspaceId, { ...draft, plan: next }, [prompt, result.answer]);
    return { answer: result.answer, plan: next, saved: updated };
  }
  await checkDays(userId, workspaceId, next);
  return { answer: result.answer, plan: next };
}
