import { z } from "zod";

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
// account, category and category+account scopes together).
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
 * `accountId` and `categoryId` address the general scope.
 */
export const scopedPostingSlotsRequestSchema = postingSlotsRequestSchema.extend({
  accountId: z.string().min(1).max(100).nullish(),
  categoryId: z.string().min(1).max(100).nullish(),
});

export type PostingSlotInput = z.infer<typeof postingSlotSchema>;

export interface PostingSlot {
  time: string;
  weekdays: number[];
}

/** A slot scope inside one workspace: `null` account/category = "all". */
export interface PostingSlotScope {
  accountId: string | null;
  categoryId: string | null;
}

export interface PostingSlotScopeSlots extends PostingSlotScope {
  slots: PostingSlot[];
}

export type EffectiveSlotSource = "category_account" | "category" | "account" | "general";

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

function scopeKey(scope: PostingSlotScope): string {
  return `${scope.categoryId ?? ""}|${scope.accountId ?? ""}`;
}

/**
 * Effective slots for a post in `categoryId` going to `accountId`: the first
 * non-empty scope of (category, account) -> (category) -> (account) ->
 * general. A scope without rows, or whose rows have no weekday enabled,
 * inherits. No category starts at (account).
 */
export function resolveEffectiveSlots(
  scopes: PostingSlotScopeSlots[],
  categoryId: string | null,
  accountId: string | null,
): { slots: PostingSlot[]; source: EffectiveSlotSource } | null {
  const byKey = new Map(scopes.map((scope) => [scopeKey(scope), scope.slots]));
  const candidates: Array<[PostingSlotScope, EffectiveSlotSource]> = [];
  if (categoryId && accountId) candidates.push([{ categoryId, accountId }, "category_account"]);
  if (categoryId) candidates.push([{ categoryId, accountId: null }, "category"]);
  if (accountId) candidates.push([{ categoryId: null, accountId }, "account"]);
  candidates.push([{ categoryId: null, accountId: null }, "general"]);

  for (const [scope, source] of candidates) {
    const slots = byKey.get(scopeKey(scope));
    if (slots && hasEnabledSlots(slots)) return { slots, source };
  }
  return null;
}

/** Groups raw rows into normalized, non-empty scopes, ordered general first. */
export function groupSlotRows(
  rows: Array<{ time: string; weekdays: number[]; accountId: string | null; categoryId: string | null }>,
): PostingSlotScopeSlots[] {
  const groups = new Map<string, { scope: PostingSlotScope; rows: PostingSlotInput[] }>();
  for (const row of rows) {
    const scope = { accountId: row.accountId, categoryId: row.categoryId };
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
        (a.accountId ?? "").localeCompare(b.accountId ?? ""),
    );
}

// Personal, general (all platforms, no category) slots. Kept as the entry
// point for existing callers (MCP schedule, legacy UI).
export async function getUserPostingSlots(userId: string): Promise<PostingSlot[]> {
  const slots = await prisma.postingSlot.findMany({
    where: { userId, workspaceId: null, accountId: null, categoryId: null },
    select: { time: true, weekdays: true },
    orderBy: { time: "asc" },
  });

  return normalizePostingSlots(slots);
}

// Replaces only the Personal general scope. Overrides (account/category
// scopes) and workspace rows are untouched.
export async function updateUserPostingSlots(userId: string, slots: PostingSlotInput[]): Promise<PostingSlot[]> {
  const normalized = normalizePostingSlots(slots);

  await prisma.$transaction([
    prisma.postingSlot.deleteMany({ where: { userId, workspaceId: null, accountId: null, categoryId: null } }),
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

async function assertAccountInWorkspace(workspace: SchedulingWorkspace, accountId: string) {
  const account = await prisma.connectedAccount.findFirst({
    where: { id: accountId, ...schedulingWorkspaceWhere(workspace) },
    select: { id: true },
  });
  if (!account) throw new NotFoundError(serverMessage("Account not found"));
}

/** Slots of one scope. Requires workspace membership (Personal: the user). */
export async function getScopedPostingSlots(
  actorId: string,
  options: { workspaceId?: string | null; accountId?: string | null; categoryId?: string | null },
): Promise<PostingSlot[]> {
  const workspace = await resolveSchedulingWorkspace(actorId, options.workspaceId, "read");
  const rows = await prisma.postingSlot.findMany({
    where: {
      ...schedulingWorkspaceWhere(workspace),
      accountId: options.accountId ?? null,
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
  external = false,
): Promise<PostingSlotScopeSlots[]> {
  const workspace = await resolveSchedulingWorkspace(actorId, workspaceId, "read");
  return loadWorkspaceSlotScopes(workspace, external);
}

/** Unchecked loader for callers that already resolved access. */
export async function loadWorkspaceSlotScopes(
  workspace: SchedulingWorkspace,
  external = false,
): Promise<PostingSlotScopeSlots[]> {
  const rows = await prisma.postingSlot.findMany({
    where: {
      ...schedulingWorkspaceWhere(workspace),
      ...(external && { NOT: { account: { is: { platform: "youtube" } } } }),
    },
    select: { time: true, weekdays: true, accountId: true, categoryId: true },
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
    accountId?: string | null;
    categoryId?: string | null;
    slots: PostingSlotInput[];
  },
): Promise<PostingSlot[]> {
  const workspace = await resolveSchedulingWorkspace(actorId, options.workspaceId, "write");
  const accountId = options.accountId ?? null;
  const categoryId = options.categoryId ?? null;
  const normalized = normalizePostingSlots(options.slots);
  if (normalized.length > MAX_POSTING_SLOTS) {
    throw new BadRequestError(
      serverMessage("A scope can have at most {{max}} posting slots.", { max: String(MAX_POSTING_SLOTS) }),
    );
  }
  if (categoryId) await assertCategoryInWorkspace(workspace, categoryId);
  if (accountId) await assertAccountInWorkspace(workspace, accountId);

  const where = { ...schedulingWorkspaceWhere(workspace), accountId, categoryId };
  // `NOT: { accountId, categoryId }` would drop every row with a NULL account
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
        accountId,
        categoryId,
        time: slot.time,
        weekdays: slot.weekdays,
      })),
    }),
  ]);

  return normalized;
}

// A row can move between two scopes. Apply both halves atomically and leave
// unrelated rows alone, including scopes created since the editor loaded.
export const slotChangesSchema = z.object({
  changes: z
    .array(scopedPostingSlotsRequestSchema)
    .min(1)
    .max(2 * MAX_WORKSPACE_SLOT_ROWS)
    .refine(
      (changes) =>
        new Set(changes.map((c) => JSON.stringify([c.accountId ?? null, c.categoryId ?? null]))).size ===
        changes.length,
    ),
});

export async function saveSlotChanges(
  actorId: string,
  workspaceId: string | null,
  changes: z.infer<typeof slotChangesSchema>["changes"],
) {
  const workspace = await resolveSchedulingWorkspace(actorId, workspaceId, "write");
  const where = schedulingWorkspaceWhere(workspace);
  const scopes = changes.map(({ accountId, categoryId }) => ({
    accountId: accountId ?? null,
    categoryId: categoryId ?? null,
  }));
  const rows = changes.flatMap(({ slots }, index) =>
    normalizePostingSlots(slots).map((slot) => ({
      ...slot,
      ...scopes[index],
      userId: workspace.ownerId,
      workspaceId: workspace.workspaceId,
    })),
  );
  const accountIds = [...new Set(rows.flatMap((r) => (r.accountId ? [r.accountId] : [])))];
  const categoryIds = [...new Set(rows.flatMap((r) => (r.categoryId ? [r.categoryId] : [])))];
  await prisma.$transaction(
    async (tx) => {
      if (
        accountIds.length > 0 &&
        (await tx.connectedAccount.count({ where: { ...where, id: { in: accountIds } } })) !== accountIds.length
      )
        throw new NotFoundError(serverMessage("Account not found"));
      if (
        categoryIds.length > 0 &&
        (await tx.postCategory.count({ where: { ...where, id: { in: categoryIds } } })) !== categoryIds.length
      )
        throw new NotFoundError(serverMessage("Category not found"));
      await tx.postingSlot.deleteMany({ where: { ...where, OR: scopes } });
      if ((await tx.postingSlot.count({ where })) + rows.length > MAX_WORKSPACE_SLOT_ROWS)
        throw new BadRequestError(
          serverMessage("A workspace can have at most {{max}} posting slots in total.", {
            max: String(MAX_WORKSPACE_SLOT_ROWS),
          }),
        );
      if (rows.length > 0) await tx.postingSlot.createMany({ data: rows });
    },
    { isolationLevel: "Serializable" },
  );
}
