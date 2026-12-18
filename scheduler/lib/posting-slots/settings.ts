import { z } from "zod";

import { getPlatformById, normalizePlatformId } from "@/components/visual/platforms";
import { serverMessage } from "@/lib/i18n/server";
import { hasEnabledSlots } from "@/lib/posting-slots/occurrences";
import { prisma } from "@/lib/prisma";
import {
  resolveSchedulingWorkspace,
  schedulingWorkspaceWhere,
  type SchedulingWorkspace,
} from "@/lib/scheduling/workspace-scope";
import { BadRequestError, NotFoundError } from "@/lib/utils/errors";

// Reasonable upper bound so the settings table (and every slot expansion on
// the client) stays small.
export const MAX_POSTING_SLOTS = 24;

// Upper bound on slot rows across all scopes of one workspace (general,
// platform, category and category+platform scopes together).
export const MAX_WORKSPACE_SLOT_ROWS = 60;

export const SLOT_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

export const postingSlotSchema = z.object({
  time: z.string().regex(SLOT_TIME_PATTERN, "Slot time must be in HH:mm format"),
  weekdays: z.array(z.number().int().min(0).max(6)).max(7),
});

export const postingSlotsRequestSchema = z.object({
  slots: z.array(postingSlotSchema).max(MAX_POSTING_SLOTS),
});

/**
 * BIGBANG body: the same slot list plus an optional scope. Omitted/null
 * `platform` and `categoryId` address the general scope.
 */
export const scopedPostingSlotsRequestSchema = postingSlotsRequestSchema.extend({
  platform: z.string().min(1).max(50).nullish(),
  categoryId: z.string().min(1).max(100).nullish(),
});

export type PostingSlotInput = z.infer<typeof postingSlotSchema>;

export interface PostingSlot {
  time: string;
  weekdays: number[];
}

/** A slot scope inside one workspace: `null` platform/category = "all". */
export interface PostingSlotScope {
  platform: string | null;
  categoryId: string | null;
}

export interface PostingSlotScopeSlots extends PostingSlotScope {
  slots: PostingSlot[];
}

export type EffectiveSlotSource = "category_platform" | "category" | "platform" | "general";

// Collapses duplicate times into one slot (union of weekdays), dedupes and
// sorts weekdays, and orders slots by time so the API always returns a
// canonical list regardless of how the client sent it.
export function normalizePostingSlots(slots: PostingSlotInput[]): PostingSlot[] {
  const byTime = new Map<string, Set<number>>();

  for (const slot of slots) {
    const weekdays = byTime.get(slot.time) ?? new Set<number>();
    for (const day of slot.weekdays) {
      weekdays.add(day);
    }
    byTime.set(slot.time, weekdays);
  }

  return [...byTime.entries()]
    .map(([time, weekdays]) => ({ time, weekdays: [...weekdays].sort((a, b) => a - b) }))
    .sort((a, b) => a.time.localeCompare(b.time));
}

/** Validates and canonicalizes a platform id ("twitter" -> "x"); null stays null. */
export function normalizeSlotPlatform(platform: string | null | undefined): string | null {
  if (platform === null || platform === undefined) return null;
  const normalized = normalizePlatformId(platform);
  if (!getPlatformById(normalized)) {
    throw new BadRequestError(serverMessage("Unknown platform: {{platform}}", { platform }));
  }
  return normalized;
}

function scopeKey(scope: PostingSlotScope): string {
  return `${scope.categoryId ?? ""}|${scope.platform ?? ""}`;
}

/**
 * Effective slots for a post in `categoryId` going to `platform`: the first
 * non-empty scope of (category, platform) -> (category) -> (platform) ->
 * general. A scope without rows, or whose rows have no weekday enabled,
 * inherits. No category starts at (platform).
 */
export function resolveEffectiveSlots(
  scopes: PostingSlotScopeSlots[],
  categoryId: string | null,
  platform: string | null,
): { slots: PostingSlot[]; source: EffectiveSlotSource } | null {
  const byKey = new Map(scopes.map((scope) => [scopeKey(scope), scope.slots]));
  const platformId = platform === null ? null : normalizePlatformId(platform);
  const candidates: Array<[PostingSlotScope, EffectiveSlotSource]> = [];
  if (categoryId && platformId) candidates.push([{ categoryId, platform: platformId }, "category_platform"]);
  if (categoryId) candidates.push([{ categoryId, platform: null }, "category"]);
  if (platformId) candidates.push([{ categoryId: null, platform: platformId }, "platform"]);
  candidates.push([{ categoryId: null, platform: null }, "general"]);

  for (const [scope, source] of candidates) {
    const slots = byKey.get(scopeKey(scope));
    if (slots && hasEnabledSlots(slots)) return { slots, source };
  }
  return null;
}

/** Groups raw rows into normalized, non-empty scopes, ordered general first. */
export function groupSlotRows(
  rows: Array<{ time: string; weekdays: number[]; platform: string | null; categoryId: string | null }>,
): PostingSlotScopeSlots[] {
  const groups = new Map<string, { scope: PostingSlotScope; rows: PostingSlotInput[] }>();
  for (const row of rows) {
    const scope = { platform: row.platform, categoryId: row.categoryId };
    const group = groups.get(scopeKey(scope)) ?? { scope, rows: [] };
    group.rows.push({ time: row.time, weekdays: row.weekdays });
    groups.set(scopeKey(scope), group);
  }
  return [...groups.values()]
    .map(({ scope, rows: grouped }) => ({ ...scope, slots: normalizePostingSlots(grouped) }))
    .filter((scope) => scope.slots.length > 0)
    .sort(
      (a, b) =>
        Number(a.categoryId !== null) - Number(b.categoryId !== null) ||
        (a.categoryId ?? "").localeCompare(b.categoryId ?? "") ||
        (a.platform ?? "").localeCompare(b.platform ?? ""),
    );
}

// Personal, general (all platforms, no category) slots. Kept as the entry
// point for existing callers (MCP schedule, legacy UI).
export async function getUserPostingSlots(userId: string): Promise<PostingSlot[]> {
  const slots = await prisma.postingSlot.findMany({
    where: { userId, workspaceId: null, platform: null, categoryId: null },
    select: { time: true, weekdays: true },
    orderBy: { time: "asc" },
  });

  return normalizePostingSlots(slots);
}

// Replaces only the Personal general scope. Overrides (platform/category
// scopes) and workspace rows are untouched.
export async function updateUserPostingSlots(userId: string, slots: PostingSlotInput[]): Promise<PostingSlot[]> {
  const normalized = normalizePostingSlots(slots);

  await prisma.$transaction([
    prisma.postingSlot.deleteMany({ where: { userId, workspaceId: null, platform: null, categoryId: null } }),
    prisma.postingSlot.createMany({
      data: normalized.map((slot) => ({ userId, time: slot.time, weekdays: slot.weekdays })),
    }),
  ]);

  return normalized;
}

async function assertCategoryInWorkspace(workspace: SchedulingWorkspace, categoryId: string) {
  const category = await prisma.postCategory.findFirst({
    where: { id: categoryId, ...schedulingWorkspaceWhere(workspace) },
    select: { id: true },
  });
  if (!category) throw new NotFoundError(serverMessage("Category not found"));
}

/** Slots of one scope. Requires workspace membership (Personal: the user). */
export async function getScopedPostingSlots(
  actorId: string,
  options: { workspaceId?: string | null; platform?: string | null; categoryId?: string | null },
): Promise<PostingSlot[]> {
  const workspace = await resolveSchedulingWorkspace(actorId, options.workspaceId, "read");
  const rows = await prisma.postingSlot.findMany({
    where: {
      ...schedulingWorkspaceWhere(workspace),
      platform: normalizeSlotPlatform(options.platform),
      categoryId: options.categoryId ?? null,
    },
    select: { time: true, weekdays: true },
    orderBy: { time: "asc" },
  });
  return normalizePostingSlots(rows);
}

/** Every non-empty scope of a workspace, general first. Requires membership. */
export async function listPostingSlotScopes(
  actorId: string,
  workspaceId?: string | null,
): Promise<PostingSlotScopeSlots[]> {
  const workspace = await resolveSchedulingWorkspace(actorId, workspaceId, "read");
  return loadWorkspaceSlotScopes(workspace);
}

/** Unchecked loader for callers that already resolved access. */
export async function loadWorkspaceSlotScopes(workspace: SchedulingWorkspace): Promise<PostingSlotScopeSlots[]> {
  const rows = await prisma.postingSlot.findMany({
    where: schedulingWorkspaceWhere(workspace),
    select: { time: true, weekdays: true, platform: true, categoryId: true },
  });
  return groupSlotRows(rows);
}

/**
 * Replaces exactly one scope of a workspace and nothing else. Requires
 * workspace Admin (Personal: the user).
 */
export async function replaceScopedPostingSlots(
  actorId: string,
  options: {
    workspaceId?: string | null;
    platform?: string | null;
    categoryId?: string | null;
    slots: PostingSlotInput[];
  },
): Promise<PostingSlot[]> {
  const workspace = await resolveSchedulingWorkspace(actorId, options.workspaceId, "write");
  const platform = normalizeSlotPlatform(options.platform);
  const categoryId = options.categoryId ?? null;
  const normalized = normalizePostingSlots(options.slots);
  if (normalized.length > MAX_POSTING_SLOTS) {
    throw new BadRequestError(
      serverMessage("A scope can have at most {{max}} posting slots.", { max: String(MAX_POSTING_SLOTS) }),
    );
  }
  if (categoryId) await assertCategoryInWorkspace(workspace, categoryId);

  const where = { ...schedulingWorkspaceWhere(workspace), platform, categoryId };
  // `NOT: { platform, categoryId }` would drop every row with a NULL platform
  // or category (SQL three-valued logic), so count everything and subtract this scope.
  const [workspaceRows, scopeRows] = await Promise.all([
    prisma.postingSlot.count({ where: schedulingWorkspaceWhere(workspace) }),
    prisma.postingSlot.count({ where }),
  ]);
  const otherRows = workspaceRows - scopeRows;
  if (otherRows + normalized.length > MAX_WORKSPACE_SLOT_ROWS) {
    throw new BadRequestError(
      serverMessage("A workspace can have at most {{max}} posting slots in total.", {
        max: String(MAX_WORKSPACE_SLOT_ROWS),
      }),
    );
  }

  await prisma.$transaction([
    prisma.postingSlot.deleteMany({ where }),
    prisma.postingSlot.createMany({
      data: normalized.map((slot) => ({
        userId: workspace.ownerId,
        workspaceId: workspace.workspaceId,
        platform,
        categoryId,
        time: slot.time,
        weekdays: slot.weekdays,
      })),
    }),
  ]);

  return normalized;
}
