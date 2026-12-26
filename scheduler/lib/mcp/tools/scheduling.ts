import { z } from "zod";

import { getPlatformName } from "@/components/visual/platforms";
import { assertPostCategory } from "@/lib/categories/service";
import {
  MAX_ACCOUNT_SCHEDULES,
  parseAccountScheduleEntries,
  planAccountSchedules,
  type AccountScheduleRow,
} from "@/lib/posting/account-schedules";
import { localDateTime } from "@/lib/posting/local-date-time";
import { computeNextSlotTimes, resolveAssistantSlotTimeZone, type NextSlotResult } from "@/lib/posting-slots/next-slot";
import { resolveAccountsWorkspace } from "@/lib/scheduling/workspace-scope";
import { BadRequestError } from "@/lib/utils/errors";

/**
 * Advanced scheduling (categories, scoped posting slots, per-platform times)
 * for MCP. Everything here is gated by `Feature.BIGBANG`: the fields are left
 * out of the tool schemas and the new tools are not registered for other
 * accounts.
 */

export const BIGBANG_POST_FIELD_NAMES = ["categoryId", "accountSchedules", "timeZone"] as const;

const accountScheduleInputSchema = z.object({
  accountId: z.string().min(1).describe("One of the post's account IDs."),
  scheduledFor: z
    .string()
    .datetime({ offset: true })
    .describe("Future publish time for this account as a full ISO 8601 datetime with timezone offset."),
});

/** Post-tool inputs that exist only for accounts with advanced scheduling. */
export const bigBangPostFields = {
  categoryId: z
    .string()
    .min(1)
    .max(100)
    .nullable()
    .optional()
    .describe(
      "Optional post category ID from list_post_categories; it must belong to the same workspace as the accounts. A category can have its own posting slots. Pass null to remove the category (update_scheduled_post). Never invent IDs.",
    ),
  accountSchedules: z
    .array(accountScheduleInputSchema)
    .max(MAX_ACCOUNT_SCHEDULES)
    .optional()
    .describe(
      'Explicit publish time per account, for one post that goes out at different times on different platforms (for example X at 09:00 and LinkedIn at 11:30). Use with postingMode "schedule" or "draft"; scheduledFor is derived from the earliest time and must not be sent. Entries must reference the post\'s accounts, once each; accounts you leave out get the earliest time. The post keeps ONE post id. For update_scheduled_post pass [] to make every account publish at the same time again.',
    ),
  timeZone: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe(
      'IANA timezone used by postingMode "next_slot" to read posting slots, such as Europe/Berlin. Used only when the user has no saved publishing timezone; the saved one always wins.',
    ),
};

export const BIGBANG_POSTING_MODE_DESCRIPTION =
  " 'next_slot' schedules each account into its next free posting slot (see get_posting_slots). Accounts can get different times, including two accounts on the same platform, but it stays ONE post. A category with shuffle picks a random upcoming slot instead of the soonest one.";

export const nextSlotSourceSchema = z.enum(["category_account", "category", "account", "general"]);

const categoryRefSchema = z.object({
  id: z.string(),
  name: z.string(),
  color: z.string(),
  paused: z.boolean().optional(),
});
const accountScheduleOutputSchema = z.object({
  accountId: z.string(),
  platform: z.string().optional(),
  scheduledFor: z.string().describe("ISO 8601 UTC time this account publishes."),
});

/** Additive output fields for post objects (BIGBANG only). */
export const bigBangPostOutputFields = {
  categoryId: z.string().nullable().optional(),
  category: categoryRefSchema.nullable().optional(),
  accountSchedules: z
    .array(accountScheduleOutputSchema)
    .optional()
    .describe(
      "Present only when the post is staggered: one entry per account with its own publish time. scheduledFor is then the earliest account time that has not published yet.",
    ),
};

export const nextSlotOutputSchema = z.object({
  timeZone: z.string(),
  platforms: z.array(
    z.object({
      platform: z.string(),
      scheduledFor: z.string(),
      localTime: z.string().describe("The same instant as YYYY-MM-DD HH:mm in timeZone."),
      source: nextSlotSourceSchema,
      accountIds: z.array(z.string()),
    }),
  ),
});

export type BigBangPostOutput = {
  categoryId?: string | null;
  category?: z.infer<typeof categoryRefSchema> | null;
  accountSchedules?: Array<{ accountId: string; platform?: string; scheduledFor: string }>;
};

/** Output fields of a post for BIGBANG accounts. Platforms are resolved by the caller. */
export function bigBangPostOutput(
  post: {
    categoryId?: string | null;
    category?: z.infer<typeof categoryRefSchema> | null;
    accountSchedules?: AccountScheduleRow[];
  },
  platformByAccount: ReadonlyMap<string, string>,
): BigBangPostOutput {
  return {
    categoryId: post.categoryId ?? null,
    category: post.category ?? null,
    ...(post.accountSchedules?.length
      ? {
          accountSchedules: post.accountSchedules.map((row) => {
            const platform = platformByAccount.get(row.accountId);
            return {
              accountId: row.accountId,
              ...(platform && { platform }),
              scheduledFor: row.scheduledFor.toISOString(),
            };
          }),
        }
      : {}),
  };
}

export interface PlannedPostSchedule {
  postingMode: "now" | "schedule" | "draft";
  scheduledFor: Date | null;
  /** Per-account rows to store; empty = not staggered. */
  accountSchedules: AccountScheduleRow[];
  categoryId: string | null;
  nextSlot?: { timeZone: string; results: NextSlotResult[] };
}

/**
 * Schedule of a new post that uses advanced scheduling: a category, explicit
 * per-account times, or `postingMode: "next_slot"`. Mirrors the REST create
 * path so both surfaces store identical rows.
 */
export async function planNewPostSchedule(
  userId: string,
  input: {
    postingMode?: "now" | "schedule" | "draft" | "next_slot";
    categoryId?: string | null;
    accountSchedules?: Array<{ accountId: string; scheduledFor: string }>;
    timeZone?: string;
    accountIds: string[];
  },
): Promise<PlannedPostSchedule> {
  const nextSlot = input.postingMode === "next_slot";
  const postingMode = input.postingMode === "next_slot" ? "schedule" : (input.postingMode ?? "now");
  const categoryId = input.categoryId ?? null;
  let workspaceId: string | null = null;
  if (categoryId) workspaceId = await assertPostCategory(userId, categoryId, input.accountIds);
  else if (nextSlot) workspaceId = await resolveAccountsWorkspace(userId, input.accountIds);

  if (!nextSlot && !input.accountSchedules?.length) {
    return { postingMode, scheduledFor: null, accountSchedules: [], categoryId };
  }
  if (postingMode === "now") {
    throw new BadRequestError(
      'Per-account times need postingMode "schedule" or "draft". Use "next_slot" or "schedule" with accountSchedules.',
    );
  }
  let nextSlotResult: PlannedPostSchedule["nextSlot"];
  let requested: AccountScheduleRow[];
  if (nextSlot) {
    const timeZone = await resolveAssistantSlotTimeZone(userId, input.timeZone);
    const results = await computeNextSlotTimes({
      userId,
      workspaceId,
      categoryId,
      accountIds: input.accountIds,
      timeZone,
    });
    nextSlotResult = { timeZone, results };
    requested = results.map((result) => ({ accountId: result.accountId, scheduledFor: result.scheduledFor }));
  } else {
    requested = parseAccountScheduleEntries(input.accountSchedules!);
  }
  const plan = planAccountSchedules({ mode: postingMode, accountIds: input.accountIds, requested });
  return {
    postingMode,
    scheduledFor: plan.scheduledFor,
    accountSchedules: plan.rows,
    categoryId,
    ...(nextSlotResult && { nextSlot: nextSlotResult }),
  };
}

export interface PlannedPostUpdate {
  scheduledFor: Date | null;
  /** Rows to store; `undefined` leaves the stored rows untouched, `[]` clears them. */
  accountSchedules: AccountScheduleRow[] | undefined;
  /** True when the update changes the post's timing. */
  touched: boolean;
  /**
   * True when the stored dispatcher pointer (`scheduledFor`) must be written
   * with this update: the per-account rows may change (account list edits
   * included), so the pointer has to follow them.
   */
  writeScheduledFor: boolean;
  nextSlot?: { timeZone: string; results: NextSlotResult[] };
}

/**
 * Schedule of an updated post when advanced scheduling is involved: the post
 * is staggered, or the request carries `next_slot`, `accountSchedules`, or a
 * category. Returns the dispatcher pointer and the rows to store. The plain
 * path (no per-account times) is delegated to `plainScheduledFor`.
 */
export async function planUpdatedPostSchedule(params: {
  userId: string;
  postId: string;
  accountIds: string[];
  targetPostingMode: "draft" | "schedule";
  currentRows: AccountScheduleRow[];
  attemptedAccountIds: string[];
  currentCategoryId: string | null;
  input: {
    postingMode?: "draft" | "schedule" | "next_slot";
    scheduledFor?: string;
    categoryId?: string | null;
    accountSchedules?: Array<{ accountId: string; scheduledFor: string }>;
    timeZone?: string;
  };
  plainScheduledFor: () => Date | null;
}): Promise<PlannedPostUpdate> {
  const { input, userId } = params;
  const nextSlot = input.postingMode === "next_slot";
  const targetPostingMode = params.targetPostingMode;
  const explicit = (input.accountSchedules?.length ?? 0) > 0;
  const clear = input.accountSchedules?.length === 0;
  const isStaggered = params.currentRows.length > 0;
  const categoryId = input.categoryId === undefined ? params.currentCategoryId : input.categoryId;
  let workspaceId: string | null = null;
  if (input.categoryId) workspaceId = await assertPostCategory(userId, input.categoryId, params.accountIds);
  else if (nextSlot) workspaceId = await resolveAccountsWorkspace(userId, params.accountIds);

  const touched = nextSlot || explicit || clear || input.scheduledFor !== undefined;
  if (!nextSlot && !explicit && !(isStaggered && !clear)) {
    return {
      scheduledFor: params.targetPostingMode === "schedule" ? params.plainScheduledFor() : null,
      accountSchedules: clear && isStaggered ? [] : undefined,
      touched,
      writeScheduledFor: touched,
    };
  }

  let nextSlotResult: PlannedPostUpdate["nextSlot"];
  let requested: AccountScheduleRow[] | undefined;
  if (nextSlot) {
    const timeZone = await resolveAssistantSlotTimeZone(userId, input.timeZone);
    const results = await computeNextSlotTimes({
      userId,
      workspaceId,
      categoryId,
      accountIds: params.accountIds,
      timeZone,
      excludePostId: params.postId,
    });
    nextSlotResult = { timeZone, results };
    requested = results.map((result) => ({ accountId: result.accountId, scheduledFor: result.scheduledFor }));
  } else if (explicit) {
    requested = parseAccountScheduleEntries(input.accountSchedules!);
  }
  const plan = planAccountSchedules({
    mode: targetPostingMode,
    accountIds: params.accountIds,
    attemptedAccountIds: params.attemptedAccountIds,
    existingRows: params.currentRows,
    requested,
    plainScheduledFor: input.scheduledFor ? new Date(input.scheduledFor) : undefined,
  });
  return {
    scheduledFor:
      params.targetPostingMode === "schedule" && !plan.scheduledFor ? params.plainScheduledFor() : plan.scheduledFor,
    accountSchedules: plan.rows.length > 0 || isStaggered ? plan.rows : undefined,
    touched,
    writeScheduledFor: true,
    ...(nextSlotResult && { nextSlot: nextSlotResult }),
  };
}

/** "2026-12-21 13:00 Europe/Berlin" for an instant. */
export function formatSlotTime(instant: Date | string, timeZone: string): string {
  return `${localDateTime(new Date(instant), timeZone).replace("T", " ")} ${timeZone}`;
}

/** The next-slot result grouped by platform, for tool output. */
export function nextSlotOutput(timeZone: string, results: NextSlotResult[]): z.infer<typeof nextSlotOutputSchema> {
  const platforms = new Map<string, z.infer<typeof nextSlotOutputSchema>["platforms"][number]>();
  for (const result of results) {
    const existing = platforms.get(`${result.platform}|${result.scheduledFor.toISOString()}`);
    if (existing) {
      existing.accountIds.push(result.accountId);
      continue;
    }
    platforms.set(`${result.platform}|${result.scheduledFor.toISOString()}`, {
      platform: result.platform,
      scheduledFor: result.scheduledFor.toISOString(),
      localTime: localDateTime(result.scheduledFor, timeZone).replace("T", " "),
      source: result.source,
      accountIds: [result.accountId],
    });
  }
  return { timeZone, platforms: [...platforms.values()] };
}

/**
 * Plain-text lines describing a post's per-platform times, grouped by distinct
 * time, e.g. "- 2026-12-21 13:00 UTC: X, LinkedIn". Empty when not staggered.
 */
export function formatPlatformTimes(
  rows: Array<{ accountId: string; platform?: string; scheduledFor: string }> | undefined,
  timeZone?: string,
): string[] {
  if (!rows?.length) return [];
  const groups = new Map<string, string[]>();
  for (const row of [...rows].sort((a, b) => a.scheduledFor.localeCompare(b.scheduledFor))) {
    const labels = groups.get(row.scheduledFor) ?? [];
    labels.push(row.platform ? getPlatformName(row.platform) : row.accountId);
    groups.set(row.scheduledFor, labels);
  }
  return [...groups].map(
    ([at, labels]) => `- ${timeZone ? formatSlotTime(at, timeZone) : at}: ${[...new Set(labels)].join(", ")}`,
  );
}
