import { AccountIdsSchema } from "@simple-post/sdk";
import { z } from "zod";

import { getPlatformName } from "@/components/visual/platforms";
import {
  categoryColorSchema,
  categoryNameSchema,
  CATEGORY_COLORS,
  type PostCategoryWithCounts,
} from "@/lib/categories/constants";
import {
  createCategory,
  deleteCategory,
  getCategory,
  getCategoryWorkspaceId,
  listCategories,
  updateCategory,
} from "@/lib/categories/service";
import { hasMcpScope, type McpScope } from "@/lib/mcp/config";
import { registerMeasuredTool } from "@/lib/mcp/registration";
import { mcpWorkspaceId, resolveMcpWorkspace } from "@/lib/mcp/workspace-scope";
import { localDateTime } from "@/lib/posting/local-date-time";
import {
  computeNextSlotTimes,
  hasSingleNextSlotTime,
  resolveAssistantSlotTimeZone,
} from "@/lib/posting-slots/next-slot";
import {
  listPostingSlotScopes,
  MAX_POSTING_SLOTS,
  postingSlotSchema,
  replaceScopedPostingSlots,
  saveSlotChanges,
  slotChangesSchema,
  type PostingSlot,
  type PostingSlotScopeSlots,
} from "@/lib/posting-slots/settings";
import { requireBigBangScheduling } from "@/lib/scheduling/access";
import { BadRequestError } from "@/lib/utils/errors";
import { assertSupportedAccounts } from "@/lib/youtube/api-access";

import { formatSlotTime, nextSlotOutput, nextSlotOutputSchema, nextSlotSourceSchema } from "./scheduling";

import type { McpToolAuthContext } from "../server";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";

const WEEKDAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function describeWeekdays(weekdays: number[]): string {
  if (weekdays.length === 7) return "every day";
  if (weekdays.length === 0) return "no days";
  return weekdays.map((day) => WEEKDAY_NAMES[day] ?? String(day)).join(", ");
}

function describeSlots(slots: PostingSlot[]): string {
  return slots.length === 0
    ? "none"
    : slots.map((slot) => `${slot.time} (${describeWeekdays(slot.weekdays)})`).join("; ");
}

function scopeLabel(scope: {
  accountId: string | null;
  categoryName?: string | null;
  categoryId: string | null;
}): string {
  const parts = [
    scope.categoryId ? `category "${scope.categoryName ?? scope.categoryId}"` : "",
    scope.accountId ? `account ${scope.accountId}` : "",
  ].filter(Boolean);
  return parts.length === 0 ? "General (all accounts)" : parts.join(" · ");
}

const slotSchema = z.object({
  time: z.string().describe("Local wall-clock time HH:mm."),
  weekdays: z.array(z.number().int()).describe("Days the slot repeats on: 0 = Sunday ... 6 = Saturday."),
});

const slotScopeOutputSchema = z.object({
  accountId: z.string().nullable().describe("Connected account ID, or null when the slots apply to every account."),
  categoryId: z.string().nullable().describe("Category ID, or null when the slots apply to posts of any category."),
  categoryName: z.string().nullable(),
  slots: z.array(slotSchema),
});

export const getPostingSlotsSchema = z.object({ workspaceId: mcpWorkspaceId });
export const getPostingSlotsOutputSchema = z.object({
  workspaceId: z.string().nullable(),
  timeZone: z.string().optional().describe("The timezone these wall-clock slot times are in."),
  scopes: z
    .array(slotScopeOutputSchema)
    .describe(
      "Every posting-slot scope with slots, general first. A post uses the first non-empty scope of: its category and account, its category, its account, then general.",
    ),
});

export const updatePostingSlotsSchema = z.object({
  workspaceId: mcpWorkspaceId,
  accountId: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe("Connected account ID from list_accounts. Omit to edit slots that apply to every account."),
  categoryId: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe("Category ID from list_post_categories. Omit to edit slots that are not tied to a category."),
  slots: z
    .array(postingSlotSchema)
    .max(MAX_POSTING_SLOTS)
    .describe(
      "The complete new slot list for this scope: {time:'HH:mm', weekdays:[0-6]} with 0 = Sunday. Replaces the scope's current slots; an empty list removes them so the scope inherits from the next broader scope.",
    ),
});
export const updatePostingSlotsOutputSchema = z.object({
  workspaceId: z.string().nullable(),
  accountId: z.string().nullable(),
  categoryId: z.string().nullable(),
  slots: z.array(slotSchema),
});

const savePostingSlotScopesSchema = slotChangesSchema.extend({ workspaceId: mcpWorkspaceId });

export const getNextPostingSlotsSchema = z.object({
  workspaceId: mcpWorkspaceId,
  accountIds: AccountIdsSchema.describe("Account IDs the post would go to. Use list_accounts to get IDs."),
  categoryId: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe("Optional post category ID; the category's own slots are used first."),
  timeZone: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe("Used only when the user has no saved publishing timezone; the saved one always wins."),
  excludePostId: z.string().min(1).max(100).optional(),
  after: z.iso.datetime({ offset: true }).optional(),
  sharedTime: z
    .boolean()
    .optional()
    .describe("Find one slot that is free for every account. Returns no slots when there is none."),
});
export const getNextPostingSlotsOutputSchema = z.object({
  timeZone: z.string(),
  staggered: z
    .boolean()
    .describe("True when the accounts get different times, so a post would carry per-account times."),
  accounts: z.array(
    z.object({
      accountId: z.string(),
      platform: z.string(),
      scheduledFor: z.string(),
      localTime: z.string(),
      source: nextSlotSourceSchema,
    }),
  ),
  platforms: nextSlotOutputSchema.shape.platforms,
});

const categoryOutputSchema = z.object({
  id: z.string(),
  name: z.string(),
  color: z.string(),
  position: z.number().int(),
  paused: z.boolean().describe("When true, scheduled posts in this category do not publish."),
  shuffle: z.boolean().describe("When true, next-slot scheduling picks a random upcoming slot."),
  postCounts: z.object({ drafts: z.number(), scheduled: z.number(), past: z.number(), failed: z.number() }).optional(),
});

export const listPostCategoriesSchema = z.object({ workspaceId: mcpWorkspaceId });
export const listPostCategoriesOutputSchema = z.object({
  workspaceId: z.string().nullable(),
  categories: z.array(categoryOutputSchema),
});

export const createPostCategorySchema = z.object({
  workspaceId: mcpWorkspaceId,
  name: categoryNameSchema.describe("Category name, 1-40 characters, unique within the workspace."),
  color: categoryColorSchema.optional().describe(`Color: ${CATEGORY_COLORS.join(", ")}. Defaults to slate.`),
  paused: z.boolean().optional().describe("Start the category paused so its posts do not publish."),
  shuffle: z.boolean().optional().describe("Pick a random upcoming slot instead of the soonest one."),
});
export const postCategoryResultSchema = z.object({ category: categoryOutputSchema });

export const updatePostCategorySchema = z.object({
  categoryId: z.string().min(1).max(100).describe("Category ID from list_post_categories."),
  name: categoryNameSchema.optional().describe("New name, 1-40 characters, unique within the workspace."),
  color: categoryColorSchema.optional(),
  position: z.number().int().min(0).max(1000).optional().describe("Display order, 0 first."),
  paused: z.boolean().optional().describe("True holds posts. False resumes publishing to connected social accounts."),
  shuffle: z.boolean().optional().describe("Turn random upcoming-slot selection on or off."),
  timeZone: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe("IANA timezone. Defaults to the publishing timezone preference, then UTC."),
});

export const deletePostCategorySchema = z.object({
  categoryId: z.string().min(1).max(100).describe("Category ID from list_post_categories."),
});
export const deletePostCategoryOutputSchema = z.object({
  deleted: z.boolean(),
  category: categoryOutputSchema,
});

function describeCategory(category: PostCategoryWithCounts): string {
  const counts = category.postCounts;
  const countText = counts
    ? ` · ${counts.drafts} drafts, ${counts.scheduled} scheduled, ${counts.past} posted, ${counts.failed} failed`
    : "";
  const flags = [category.paused ? "paused" : "", category.shuffle ? "shuffle" : ""].filter(Boolean).join(", ");
  return `${category.name} (${category.color}) · ID ${category.id}${flags ? ` · ${flags}` : ""}${countText}`;
}

type Scope = McpScope;

/** Registers the BIGBANG scheduling tools. Callers register them only when `bigBangEnabled`. */
export function registerSchedulingTools(
  server: McpServer,
  context: McpToolAuthContext,
  requireScope: (scope: Scope, workspaceId?: string) => void,
  onError: (error: unknown) => CallToolResult,
) {
  const meta = (scope: Scope) => ({
    securitySchemes: [{ type: "oauth2" as const, scopes: [scope] }],
    // The MCP App's settings, category filters and schedule picker call the same tools.
    ui: { visibility: ["model", "app"] as ("model" | "app")[] },
  });
  // `workspace` is the target workspace, or a lookup for tools addressed by an
  // object ID (a category) whose workspace is only known after loading it.
  const run = async (
    scope: Scope,
    target: string | undefined | (() => Promise<string | null>),
    action: () => Promise<{ result: Record<string, unknown>; text: string }>,
  ): Promise<CallToolResult> => {
    try {
      let workspaceId: string | undefined;
      if (typeof target === "function") {
        // A missing OAuth scope is reported before anything is looked up.
        if (!hasMcpScope(context.scope, scope)) requireScope(scope, undefined);
        await requireBigBangScheduling(context.userId);
        workspaceId = (await target()) ?? undefined;
        requireScope(scope, workspaceId);
      } else {
        workspaceId = target;
        requireScope(scope, workspaceId);
        await requireBigBangScheduling(context.userId);
      }
      // Membership and the team pilot are checked here; admin-only writes are
      // enforced by the service, which resolves the same workspace again.
      if (workspaceId) await resolveMcpWorkspace(context, workspaceId, false);
      const { result, text } = await action();
      return { structuredContent: result, content: [{ type: "text", text }] };
    } catch (error) {
      return onError(error);
    }
  };
  const read = { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true };

  registerMeasuredTool(
    context,
    server,
    "get_posting_slots",
    {
      title: "Get posting slots",
      description:
        "Use this when the user asks when they usually post, what their posting slots or schedule times are, or before changing them. Returns every posting-slot scope with slots: general slots for all accounts, account-specific slots, and category slots. A post uses the first non-empty scope of category+account, category, account, then general. Omit workspaceId for Personal; pass a team workspaceId from list_workspaces for that workspace's slots. Slot times are local wall-clock times in the timezone used when scheduling. It only reads SimplePost data.",
      inputSchema: getPostingSlotsSchema,
      outputSchema: getPostingSlotsOutputSchema,
      annotations: read,
      _meta: meta("posts:read"),
    },
    (input) =>
      run("posts:read", input.workspaceId, async () => {
        const [scopes, categories, timeZone] = await Promise.all([
          listPostingSlotScopes(context.userId, input.workspaceId, true),
          listCategories(context.userId, input.workspaceId),
          resolveAssistantSlotTimeZone(context.userId),
        ]);
        const names = new Map(categories.map((category) => [category.id, category.name]));
        const withNames: Array<PostingSlotScopeSlots & { categoryName: string | null }> = scopes.map((scope) => ({
          ...scope,
          categoryName: scope.categoryId ? (names.get(scope.categoryId) ?? null) : null,
        }));
        if (!withNames.some((scope) => scope.accountId === null && scope.categoryId === null)) {
          withNames.unshift({ accountId: null, categoryId: null, categoryName: null, slots: [] });
        }
        const text = [
          input.workspaceId ? `Posting slots for workspace ${input.workspaceId}:` : "Posting slots (Personal):",
          `Times are in ${timeZone}.`,
          ...withNames.map((scope) => `- ${scopeLabel(scope)}: ${describeSlots(scope.slots)}`),
        ].join("\n");
        return { result: { workspaceId: input.workspaceId ?? null, timeZone, scopes: withNames }, text };
      }),
  );

  registerMeasuredTool(
    context,
    server,
    "update_posting_slots",
    {
      title: "Update posting slots",
      description:
        "Use this when the user asks to set, change, or clear posting slots. It replaces exactly one scope's slots and leaves every other scope untouched: omit accountId and categoryId for the general slots, pass accountId for that account's slots (they override the general slots for that account), pass categoryId for a category's own slots, or both. An empty slots list removes that scope so it inherits again. Read the current slots with get_posting_slots first and send the complete new list. In a team workspace only workspace admins can change slots. Do not use for one-off post times; use create_post.",
      inputSchema: updatePostingSlotsSchema,
      outputSchema: updatePostingSlotsOutputSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false, idempotentHint: true },
      _meta: meta("posts:write"),
    },
    (input) =>
      run("posts:write", input.workspaceId, async () => {
        if (input.accountId) {
          const { userId } = await resolveMcpWorkspace(context, input.workspaceId);
          await assertSupportedAccounts(userId, [input.accountId]);
        }
        const slots = await replaceScopedPostingSlots(context.userId, {
          workspaceId: input.workspaceId,
          accountId: input.accountId,
          categoryId: input.categoryId,
          slots: input.slots,
        });
        const accountId = input.accountId ?? null;
        const categoryId = input.categoryId ?? null;
        return {
          result: { workspaceId: input.workspaceId ?? null, accountId, categoryId, slots },
          text: `Saved ${scopeLabel({ accountId, categoryId })} posting slots: ${describeSlots(slots)}.`,
        };
      }),
  );

  // The settings editor can move slots between scopes, which must save as one change.
  registerMeasuredTool(
    context,
    server,
    "save_posting_slot_scopes",
    {
      title: "Update posting slots",
      inputSchema: savePostingSlotScopesSchema,
      outputSchema: z.object({ ok: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false, idempotentHint: true },
      _meta: { ...meta("posts:write"), ui: { visibility: ["app"] } },
    },
    (input) =>
      run("posts:write", input.workspaceId, async () => {
        const accountIds = input.changes.flatMap(({ accountId }) => (accountId ? [accountId] : []));
        if (accountIds.length > 0) {
          const { userId } = await resolveMcpWorkspace(context, input.workspaceId);
          await assertSupportedAccounts(userId, accountIds);
        }
        await saveSlotChanges(context.userId, input.workspaceId ?? null, input.changes);
        return { result: { ok: true }, text: "Saved posting slots." };
      }),
  );

  registerMeasuredTool(
    context,
    server,
    "get_next_posting_slots",
    {
      title: "Get next posting slots",
      description:
        'Use this when the user asks what the next free posting slot is, or wants to preview "post to the next slot" before scheduling. For each account it returns the next free slot using the effective slots (category and account, category, account, then general) and skipping times that account already has a scheduled post. Two accounts on the same platform can get different times. A category with shuffle picks a random slot in the next 14 days instead of the soonest one. It does not create or change anything; to schedule there use create_post with postingMode "next_slot".',
      inputSchema: getNextPostingSlotsSchema,
      outputSchema: getNextPostingSlotsOutputSchema,
      annotations: read,
      _meta: meta("posts:read"),
    },
    (input) =>
      run("posts:read", input.workspaceId, async () => {
        const timeZone = await resolveAssistantSlotTimeZone(context.userId, input.timeZone);
        const results = await computeNextSlotTimes({
          userId: context.userId,
          workspaceId: input.workspaceId,
          categoryId: input.categoryId,
          accountIds: input.accountIds,
          timeZone,
          excludePostId: input.excludePostId,
          sharedTime: input.sharedTime,
          ...(input.after && { after: new Date(input.after) }),
        });
        const grouped = nextSlotOutput(timeZone, results);
        const staggered = !hasSingleNextSlotTime(results);
        const text = [
          results.length === 0
            ? "No free slot was found for these accounts."
            : staggered
              ? "Next free slots (accounts get different times, so one post would be staggered):"
              : "Next free slot:",
          ...results.map(
            (entry) =>
              `- ${getPlatformName(entry.platform)} ${entry.accountId}: ${formatSlotTime(entry.scheduledFor, timeZone)} (${entry.scheduledFor.toISOString()}, ${entry.source} slot)`,
          ),
        ].join("\n");
        return {
          result: {
            timeZone,
            staggered,
            accounts: results.map((result) => ({
              accountId: result.accountId,
              platform: result.platform,
              scheduledFor: result.scheduledFor.toISOString(),
              localTime: localDateTime(result.scheduledFor, timeZone).replace("T", " "),
              source: result.source,
            })),
            platforms: grouped.platforms,
          },
          text,
        };
      }),
  );

  registerMeasuredTool(
    context,
    server,
    "list_post_categories",
    {
      title: "List post categories",
      description:
        "Use this when the user asks about their post categories or wants to tag, filter, or schedule by category. Returns each category's ID, name, color, order and how many posts it has (drafts, scheduled, posted, failed). Omit workspaceId for Personal; pass a team workspaceId from list_workspaces for that workspace. Pass a category ID as categoryId to create_post, update_scheduled_post, inspect_posts or get_schedule. It only reads SimplePost data.",
      inputSchema: listPostCategoriesSchema,
      outputSchema: listPostCategoriesOutputSchema,
      annotations: read,
      _meta: meta("posts:read"),
    },
    (input) =>
      run("posts:read", input.workspaceId, async () => {
        const categories = await listCategories(context.userId, input.workspaceId, { includePostCounts: true });
        return {
          result: { workspaceId: input.workspaceId ?? null, categories },
          text:
            categories.length === 0
              ? "No post categories yet. Use create_post_category to add one."
              : ["Post categories:", ...categories.map((category) => `- ${describeCategory(category)}`)].join("\n"),
        };
      }),
  );

  registerMeasuredTool(
    context,
    server,
    "create_post_category",
    {
      title: "Create a post category",
      description:
        "Use this when the user asks to create a new post category such as Promotions or Behind the scenes. A workspace can have up to 20 categories with unique names. In a team workspace only workspace admins can create categories. Returns the category ID to use with create_post or update_posting_slots.",
      inputSchema: createPostCategorySchema,
      outputSchema: postCategoryResultSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: false },
      _meta: meta("posts:write"),
    },
    (input) =>
      run("posts:write", input.workspaceId, async () => {
        const category = await createCategory(context.userId, input.workspaceId, {
          name: input.name,
          ...(input.color && { color: input.color }),
          ...(input.paused !== undefined && { paused: input.paused }),
          ...(input.shuffle !== undefined && { shuffle: input.shuffle }),
        });
        return { result: { category }, text: `Created category ${describeCategory(category)}.` };
      }),
  );

  registerMeasuredTool(
    context,
    server,
    "update_post_category",
    {
      title: "Update a post category",
      description:
        "Use this when the user asks to rename, recolor, reorder, pause, resume, or shuffle a post category. Pass categoryId and only the fields that change. Pausing holds scheduled posts until you resume the category, which moves overdue ones to the next free slots. Shuffle makes next-slot scheduling pick a random upcoming slot. In a team workspace only workspace admins can change categories.",
      inputSchema: updatePostCategorySchema,
      outputSchema: postCategoryResultSchema,
      // Resuming makes queued posts eligible for delivery to external social networks.
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true, idempotentHint: true },
      _meta: meta("posts:write"),
    },
    (input) =>
      run(
        "posts:write",
        () => getCategoryWorkspaceId(context.userId, input.categoryId),
        async () => {
          const { categoryId, timeZone, ...changes } = input;
          if (Object.values(changes).every((value) => value === undefined)) {
            throw new BadRequestError("Provide at least one of name, color, position, paused, or shuffle to update.");
          }
          const category = await updateCategory(context.userId, categoryId, {
            ...changes,
            // Resuming moves overdue posts into slots, which follow the saved timezone.
            timeZone:
              changes.paused === false ? await resolveAssistantSlotTimeZone(context.userId, timeZone) : timeZone,
          });
          return { result: { category }, text: `Updated category ${describeCategory(category)}.` };
        },
      ),
  );

  registerMeasuredTool(
    context,
    server,
    "delete_post_category",
    {
      title: "Delete a post category",
      description:
        "Use this when the user asks to delete a post category. Its posts are kept but become uncategorized, and the category's own posting slots are deleted. Confirm with the user first when the category has posts or slots. In a team workspace only workspace admins can delete categories.",
      inputSchema: deletePostCategorySchema,
      outputSchema: deletePostCategoryOutputSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false, idempotentHint: true },
      _meta: meta("posts:write"),
    },
    (input) =>
      run(
        "posts:write",
        () => getCategoryWorkspaceId(context.userId, input.categoryId),
        async () => {
          const category = await getCategory(context.userId, input.categoryId);
          await deleteCategory(context.userId, input.categoryId);
          return {
            result: { deleted: true, category },
            text: `Deleted category "${category.name}". Its posts are now uncategorized and its own posting slots were removed.`,
          };
        },
      ),
  );
}
