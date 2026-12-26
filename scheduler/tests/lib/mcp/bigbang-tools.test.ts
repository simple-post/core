jest.mock("@/lib/prisma", () => ({ prisma: { connectedAccount: { findMany: jest.fn(async () => []) } } }));
jest.mock("@/lib/youtube/api-access", () => ({
  ...jest.requireActual("@/lib/youtube/api-access"),
  externalPostListFilter: jest.fn(async () => ({})),
  assertSupportedAccounts: jest.fn(),
  assertSupportedPost: jest.fn(),
}));
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { McpServer, type StandardSchemaWithJSON } from "@modelcontextprotocol/server";

import {
  createCategory,
  deleteCategory,
  getCategory,
  getCategoryWorkspaceId,
  listCategories,
  updateCategory,
} from "@/lib/categories/service";
import { BIGBANG_SCHEDULING_INSTRUCTIONS, registerTools, SERVER_INSTRUCTIONS } from "@/lib/mcp/server";
import { createPost } from "@/lib/mcp/tools/posts";
import { getSchedule } from "@/lib/mcp/tools/schedule";
import { resolveMcpWorkspace } from "@/lib/mcp/workspace-scope";
import { computeNextSlotTimes } from "@/lib/posting-slots/next-slot";
import { listPostingSlotScopes, replaceScopedPostingSlots } from "@/lib/posting-slots/settings";
import { requireBigBangScheduling } from "@/lib/scheduling/access";
import { ForbiddenError, NotFoundError } from "@/lib/utils/errors";

jest.mock("@modelcontextprotocol/ext-apps/server", () => ({ registerAppTool: jest.fn() }));
jest.mock("@/lib/mcp/ui/resources", () => ({ registerMcpUiResources: jest.fn() }));
jest.mock("@/lib/categories/service", () => ({
  createCategory: jest.fn(),
  deleteCategory: jest.fn(),
  getCategory: jest.fn(),
  getCategoryWorkspaceId: jest.fn(),
  listCategories: jest.fn(),
  updateCategory: jest.fn(),
  assertPostCategory: jest.fn(),
}));
jest.mock("@/lib/posting-slots/settings", () => ({
  ...jest.requireActual("@/lib/posting-slots/settings"),
  listPostingSlotScopes: jest.fn(),
  replaceScopedPostingSlots: jest.fn(),
}));
jest.mock("@/lib/posting-slots/next-slot", () => ({
  computeNextSlotTimes: jest.fn(),
  hasSingleNextSlotTime: jest.requireActual("@/lib/posting-slots/next-slot").hasSingleNextSlotTime,
  resolveAssistantSlotTimeZone: jest.fn(async (_user: string, suggested?: string) => suggested ?? "UTC"),
}));
jest.mock("@/lib/scheduling/access", () => ({ requireBigBangScheduling: jest.fn() }));
jest.mock("@/lib/mcp/tools/schedule", () => ({
  ...jest.requireActual("@/lib/mcp/tools/schedule"),
  getSchedule: jest.fn(),
}));
jest.mock("@/lib/mcp/tools/posts", () => ({
  ...jest.requireActual("@/lib/mcp/tools/posts"),
  createPost: jest.fn(),
}));
jest.mock("@/lib/mcp/workspace-scope", () => ({
  ...jest.requireActual("@/lib/mcp/workspace-scope"),
  resolveMcpWorkspace: jest.fn(),
}));

type Context = Parameters<typeof registerTools>[1];
type ToolResult = { isError?: boolean; structuredContent?: unknown; content: Array<{ text: string }> };
const NEW_TOOLS = [
  "get_posting_slots",
  "update_posting_slots",
  "get_next_posting_slots",
  "list_post_categories",
  "create_post_category",
  "update_post_category",
  "delete_post_category",
];
/** Hidden from the model. The MCP App's settings editor calls them. */
const APP_TOOLS = ["save_posting_slot_scopes"];
const FULL_SCOPE = "accounts:read posts:read posts:validate posts:write";

function register(context: Partial<Context> = {}) {
  jest.mocked(registerAppTool).mockClear();
  registerTools(new McpServer({ name: "test", version: "1" }), { userId: "user", scope: FULL_SCOPE, ...context });
  return jest.mocked(registerAppTool).mock.calls;
}

function tool(calls: ReturnType<typeof register>, name: string) {
  const call = calls.find((entry) => entry[1] === name);
  if (!call) throw new Error(`${name} is not registered`);
  return {
    config: call[2],
    run: (input: unknown) => call[3](input as never, {} as never) as Promise<ToolResult>,
  };
}

function inputSchema(config: { inputSchema?: unknown }) {
  return (config.inputSchema as StandardSchemaWithJSON)["~standard"].jsonSchema.input({ target: "draft-2020-12" }) as {
    properties: Record<string, { enum?: string[] }>;
  };
}

function outputProperties(config: { outputSchema?: unknown }, path: string[] = []) {
  let schema = (config.outputSchema as StandardSchemaWithJSON)["~standard"].jsonSchema.output({
    target: "draft-2020-12",
  }) as { properties?: Record<string, unknown> };
  for (const key of path) schema = (schema.properties as Record<string, typeof schema>)[key];
  return Object.keys(schema.properties ?? {});
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(requireBigBangScheduling).mockReset().mockResolvedValue(undefined);
  jest
    .mocked(resolveMcpWorkspace)
    .mockReset()
    .mockResolvedValue({} as never);
});

describe("schema gating", () => {
  it.each([
    ["create_post", ["categoryId", "accountSchedules", "timeZone"]],
    ["update_scheduled_post", ["categoryId", "accountSchedules", "timeZone"]],
    ["inspect_posts", ["categoryId"]],
    ["get_schedule", ["categoryId"]],
    ["show_schedule", ["categoryId"]],
  ])("advertises the %s advanced fields only with BIGBANG", (name, fields) => {
    for (const field of fields) {
      expect(inputSchema(tool(register(), name).config).properties).not.toHaveProperty(field);
      expect(inputSchema(tool(register({ bigBangEnabled: false }), name).config).properties).not.toHaveProperty(field);
      expect(inputSchema(tool(register({ bigBangEnabled: true }), name).config).properties).toHaveProperty(field);
    }
  });

  it("offers postingMode next_slot only with BIGBANG", () => {
    expect(inputSchema(tool(register(), "create_post").config).properties.postingMode.enum).toEqual([
      "now",
      "schedule",
      "draft",
    ]);
    expect(
      inputSchema(tool(register({ bigBangEnabled: true }), "create_post").config).properties.postingMode.enum,
    ).toEqual(["now", "schedule", "draft", "next_slot"]);
    expect(inputSchema(tool(register(), "update_scheduled_post").config).properties.postingMode.enum).toEqual([
      "draft",
      "schedule",
    ]);
    expect(
      inputSchema(tool(register({ bigBangEnabled: true }), "update_scheduled_post").config).properties.postingMode.enum,
    ).toEqual(["draft", "schedule", "next_slot"]);
  });

  it("combines with image fitting independently", () => {
    const both = inputSchema(tool(register({ bigBangEnabled: true, imageFittingEnabled: true }), "create_post").config);
    expect(both.properties).toHaveProperty("imageFit");
    expect(both.properties).toHaveProperty("categoryId");
    const fittingOnly = inputSchema(tool(register({ imageFittingEnabled: true }), "create_post").config);
    expect(fittingOnly.properties).toHaveProperty("imageFit");
    expect(fittingOnly.properties).not.toHaveProperty("categoryId");
    const bigBangOnly = inputSchema(tool(register({ bigBangEnabled: true }), "create_post").config);
    expect(bigBangOnly.properties).not.toHaveProperty("imageFit");
  });

  it("never offers the advanced fields on preview_post or validate_post", () => {
    const calls = register({ bigBangEnabled: true });
    for (const name of ["preview_post", "validate_post"]) {
      const { properties } = inputSchema(tool(calls, name).config);
      for (const field of ["categoryId", "accountSchedules", "timeZone"]) expect(properties).not.toHaveProperty(field);
    }
    expect(inputSchema(tool(calls, "preview_post").config).properties.postingMode.enum).toEqual([
      "now",
      "schedule",
      "draft",
    ]);
  });

  it("extends output schemas and descriptions only with BIGBANG", () => {
    const plain = tool(register(), "create_post");
    const advanced = tool(register({ bigBangEnabled: true }), "create_post");
    expect(outputProperties(plain.config)).not.toContain("nextSlot");
    expect(outputProperties(advanced.config)).toContain("nextSlot");
    expect(outputProperties(plain.config, ["post"])).not.toContain("accountSchedules");
    expect(outputProperties(advanced.config, ["post"])).toEqual(
      expect.arrayContaining(["category", "categoryId", "accountSchedules"]),
    );
    expect(plain.config.description).not.toContain("next_slot");
    expect(advanced.config.description).toContain("next_slot");
    expect(tool(register(), "get_schedule").config.description).not.toContain("categoryId");
    expect(tool(register({ bigBangEnabled: true }), "get_schedule").config.description).toContain("categoryId");
    for (const name of ["get_schedule", "show_schedule"]) {
      const standard = inputSchema(tool(register(), name).config).properties;
      const pilot = inputSchema(tool(register({ bigBangEnabled: true }), name).config).properties;
      expect(standard).toHaveProperty("timeZone");
      expect(standard).not.toHaveProperty("categoryId");
      expect(pilot).toHaveProperty("timeZone");
      expect(pilot).toHaveProperty("categoryId");
    }
    expect(tool(register(), "inspect_posts").config.description).not.toContain("categoryId");
    expect(tool(register({ bigBangEnabled: true }), "inspect_posts").config.description).toContain("categoryId");
  });

  it("keeps the public tool list unchanged without BIGBANG", () => {
    const names = register().map((call) => call[1]);
    for (const name of [...NEW_TOOLS, ...APP_TOOLS]) expect(names).not.toContain(name);
    expect(register({ bigBangEnabled: true }).map((call) => call[1])).toEqual(
      expect.arrayContaining([...names, ...NEW_TOOLS, ...APP_TOOLS]),
    );
    expect(register({ bigBangEnabled: true }).length).toBe(names.length + NEW_TOOLS.length + APP_TOOLS.length);
    for (const name of APP_TOOLS)
      expect(tool(register({ bigBangEnabled: true }), name).config._meta).toMatchObject({
        ui: { visibility: ["app"] },
      });
  });

  it("keeps the advanced guidance out of the base instructions", () => {
    expect(SERVER_INSTRUCTIONS).not.toContain("next_slot");
    for (const term of [
      "next_slot",
      "accountSchedules",
      "get_posting_slots",
      "update_posting_slots",
      "get_next_posting_slots",
      "list_post_categories",
      "ONE post id",
    ]) {
      expect(BIGBANG_SCHEDULING_INSTRUCTIONS).toContain(term);
    }
  });

  it("annotates the new tools with correct read and write hints", () => {
    const calls = register({ bigBangEnabled: true });
    const hints = (name: string) => tool(calls, name).config.annotations;
    for (const name of ["get_posting_slots", "get_next_posting_slots", "list_post_categories"]) {
      expect(hints(name)).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true });
      expect(tool(calls, name).config._meta).toMatchObject({
        securitySchemes: [{ type: "oauth2", scopes: ["posts:read"] }],
      });
    }
    for (const name of [
      "update_posting_slots",
      "create_post_category",
      "update_post_category",
      "delete_post_category",
    ]) {
      expect(hints(name)?.readOnlyHint).toBe(false);
      expect(tool(calls, name).config._meta).toMatchObject({
        securitySchemes: [{ type: "oauth2", scopes: ["posts:write"] }],
      });
    }
    expect(hints("delete_post_category")?.destructiveHint).toBe(true);
    expect(hints("update_posting_slots")?.destructiveHint).toBe(true);
    expect(hints("create_post_category")?.destructiveHint).toBe(false);
    for (const name of NEW_TOOLS) expect(tool(calls, name).config.description).toMatch(/^Use this when/);
  });
});

describe("posting slot tools", () => {
  const calls = () => register({ bigBangEnabled: true });

  it("reads every slot scope with category names and always shows the general scope", async () => {
    jest.mocked(listPostingSlotScopes).mockResolvedValue([
      { accountId: "x-1", categoryId: null, slots: [{ time: "10:00", weekdays: [1, 3] }] },
      { accountId: null, categoryId: "cat-1", slots: [{ time: "08:30", weekdays: [0, 1, 2, 3, 4, 5, 6] }] },
    ]);
    jest
      .mocked(listCategories)
      .mockResolvedValue([{ id: "cat-1", name: "Promos", color: "blue", position: 0, paused: false, shuffle: false }]);

    const result = await tool(calls(), "get_posting_slots").run({});

    expect(listPostingSlotScopes).toHaveBeenCalledWith("user", undefined, true);
    expect(result.structuredContent).toEqual({
      workspaceId: null,
      timeZone: "UTC",
      scopes: [
        { accountId: null, categoryId: null, categoryName: null, slots: [] },
        { accountId: "x-1", categoryId: null, categoryName: null, slots: [{ time: "10:00", weekdays: [1, 3] }] },
        {
          accountId: null,
          categoryId: "cat-1",
          categoryName: "Promos",
          slots: [{ time: "08:30", weekdays: [0, 1, 2, 3, 4, 5, 6] }],
        },
      ],
    });
    const text = result.content[0].text;
    expect(text).toContain("Times are in UTC.");
    expect(text).toContain('category "Promos": 08:30 (every day)');
    expect(text).toContain("10:00 (Mon, Wed)");
  });

  it("passes a team workspace through to the services", async () => {
    jest.mocked(listPostingSlotScopes).mockResolvedValue([]);
    jest.mocked(listCategories).mockResolvedValue([]);

    await tool(calls(), "get_posting_slots").run({ workspaceId: "ws-1" });

    expect(resolveMcpWorkspace).toHaveBeenCalledWith(expect.objectContaining({ userId: "user" }), "ws-1", false);
    expect(listPostingSlotScopes).toHaveBeenCalledWith("user", "ws-1", true);
  });

  it("replaces exactly one scope", async () => {
    const slots = [{ time: "09:00", weekdays: [1, 2, 3, 4, 5] }];
    jest.mocked(replaceScopedPostingSlots).mockResolvedValue(slots);

    const result = await tool(calls(), "update_posting_slots").run({
      accountId: "bluesky",
      categoryId: "cat-1",
      slots,
    });

    expect(replaceScopedPostingSlots).toHaveBeenCalledWith("user", {
      workspaceId: undefined,
      accountId: "bluesky",
      categoryId: "cat-1",
      slots,
    });
    expect(result.structuredContent).toEqual({ workspaceId: null, accountId: "bluesky", categoryId: "cat-1", slots });
    expect(result.content[0].text).toContain("09:00 (Mon, Tue, Wed, Thu, Fri)");
  });

  it("surfaces a workspace permission error for non-admins", async () => {
    jest
      .mocked(replaceScopedPostingSlots)
      .mockRejectedValue(new ForbiddenError("Your workspace permissions do not allow this action"));

    const result = await tool(calls(), "update_posting_slots").run({ workspaceId: "ws-1", slots: [] });

    expect(result).toMatchObject({ isError: true });
    expect(JSON.stringify(result)).toContain("workspace permissions");
  });

  it("denies writes without the posts:write scope and reads without posts:read", async () => {
    const readOnly = register({ bigBangEnabled: true, scope: "posts:read" });
    const write = await tool(readOnly, "update_posting_slots").run({ slots: [] });
    expect(write).toMatchObject({ isError: true });
    expect(JSON.stringify(write)).toContain("posts:write");
    expect(replaceScopedPostingSlots).not.toHaveBeenCalled();

    const noRead = register({ bigBangEnabled: true, scope: "accounts:read" });
    const read = await tool(noRead, "get_posting_slots").run({});
    expect(read).toMatchObject({ isError: true });
    expect(JSON.stringify(read)).toContain("posts:read");
    expect(listPostingSlotScopes).not.toHaveBeenCalled();
  });

  it("refuses a workspace outside the team pilot and stops when the feature was removed", async () => {
    jest.mocked(resolveMcpWorkspace).mockRejectedValue(new NotFoundError("Workspace not found"));
    const missing = await tool(calls(), "get_posting_slots").run({ workspaceId: "ws-1" });
    expect(missing).toMatchObject({ isError: true });
    expect(JSON.stringify(missing)).toContain("Workspace not found");

    jest.mocked(requireBigBangScheduling).mockRejectedValue(new ForbiddenError("Advanced scheduling is not enabled"));
    const gone = await tool(calls(), "list_post_categories").run({});
    expect(gone).toMatchObject({ isError: true });
    expect(listCategories).not.toHaveBeenCalled();
  });

  it("previews the next slot per platform and flags staggered results", async () => {
    const first = new Date("2099-01-05T09:00:00.000Z");
    const second = new Date("2099-01-05T10:00:00.000Z");
    jest.mocked(computeNextSlotTimes).mockResolvedValue([
      { accountId: "x-1", platform: "x", scheduledFor: first, source: "account" },
      { accountId: "x-2", platform: "x", scheduledFor: first, source: "account" },
      { accountId: "bluesky-1", platform: "bluesky", scheduledFor: second, source: "category" },
    ]);

    const result = await tool(calls(), "get_next_posting_slots").run({
      accountIds: ["x-1", "x-2", "bluesky-1"],
      categoryId: "cat-1",
      timeZone: "Europe/Berlin",
    });

    expect(computeNextSlotTimes).toHaveBeenCalledWith({
      userId: "user",
      workspaceId: undefined,
      categoryId: "cat-1",
      accountIds: ["x-1", "x-2", "bluesky-1"],
      timeZone: "Europe/Berlin",
    });
    expect(result.structuredContent).toMatchObject({
      timeZone: "Europe/Berlin",
      staggered: true,
      platforms: [
        { platform: "x", scheduledFor: first.toISOString(), localTime: "2099-01-05 10:00", accountIds: ["x-1", "x-2"] },
        {
          platform: "bluesky",
          scheduledFor: second.toISOString(),
          localTime: "2099-01-05 11:00",
          source: "category",
          accountIds: ["bluesky-1"],
        },
      ],
    });
    expect(result.content[0].text).toContain("staggered");

    jest
      .mocked(computeNextSlotTimes)
      .mockResolvedValue([{ accountId: "x-1", platform: "x", scheduledFor: first, source: "general" }]);
    const single = await tool(calls(), "get_next_posting_slots").run({ accountIds: ["x-1"] });
    expect(single.structuredContent).toMatchObject({ timeZone: "UTC", staggered: false });
  });
});

describe("category tools", () => {
  const calls = () => register({ bigBangEnabled: true });
  const category = { id: "cat-1", name: "Promos", color: "blue" as const, position: 0, paused: false, shuffle: false };

  it("lists categories with post counts", async () => {
    jest
      .mocked(listCategories)
      .mockResolvedValue([{ ...category, postCounts: { drafts: 1, scheduled: 2, past: 3, failed: 0 } }]);

    const result = await tool(calls(), "list_post_categories").run({});

    expect(listCategories).toHaveBeenCalledWith("user", undefined, { includePostCounts: true });
    expect(result.structuredContent).toMatchObject({
      workspaceId: null,
      categories: [{ id: "cat-1", name: "Promos" }],
    });
    expect(result.content[0].text).toContain("1 drafts, 2 scheduled, 3 posted, 0 failed");
  });

  it("creates, updates and deletes a category", async () => {
    jest.mocked(createCategory).mockResolvedValue(category as never);
    const created = await tool(calls(), "create_post_category").run({ name: "Promos", color: "blue" });
    expect(createCategory).toHaveBeenCalledWith("user", undefined, { name: "Promos", color: "blue" });
    expect(created.structuredContent).toEqual({ category });

    jest.mocked(updateCategory).mockResolvedValue({ ...category, name: "Sales" } as never);
    const updated = await tool(calls(), "update_post_category").run({ categoryId: "cat-1", name: "Sales" });
    expect(updateCategory).toHaveBeenCalledWith("user", "cat-1", { name: "Sales" });
    expect(updated.structuredContent).toMatchObject({ category: { name: "Sales" } });

    jest.mocked(getCategory).mockResolvedValue(category as never);
    jest.mocked(deleteCategory).mockResolvedValue(undefined);
    const deleted = await tool(calls(), "delete_post_category").run({ categoryId: "cat-1" });
    expect(deleteCategory).toHaveBeenCalledWith("user", "cat-1");
    expect(deleted.structuredContent).toEqual({ deleted: true, category });
    expect(deleted.content[0].text).toContain("uncategorized");
  });

  it("requires a change when updating and reports permission errors", async () => {
    const empty = await tool(calls(), "update_post_category").run({ categoryId: "cat-1" });
    expect(empty).toMatchObject({ isError: true });
    expect(updateCategory).not.toHaveBeenCalled();

    jest
      .mocked(createCategory)
      .mockRejectedValue(new ForbiddenError("Your workspace permissions do not allow this action"));
    const denied = await tool(calls(), "create_post_category").run({ workspaceId: "ws-1", name: "Promos" });
    expect(denied).toMatchObject({ isError: true });
    expect(JSON.stringify(denied)).toContain("workspace permissions");

    jest.mocked(getCategory).mockResolvedValue(category as never);
    jest
      .mocked(deleteCategory)
      .mockRejectedValue(new ForbiddenError("Your workspace permissions do not allow this action"));
    const notDeleted = await tool(calls(), "delete_post_category").run({ categoryId: "cat-1" });
    expect(notDeleted).toMatchObject({ isError: true });

    const noWrite = register({ bigBangEnabled: true, scope: "posts:read" });
    const scoped = await tool(noWrite, "create_post_category").run({ name: "Promos" });
    expect(JSON.stringify(scoped)).toContain("posts:write");
    expect(JSON.stringify(await tool(noWrite, "delete_post_category").run({ categoryId: "cat-1" }))).toContain(
      "posts:write",
    );
  });
});

describe("category tools for team-only tokens", () => {
  const category = { id: "cat-1", name: "Promos", color: "blue" as const, position: 0, paused: false, shuffle: false };
  const teamOnly = () => register({ bigBangEnabled: true, teamOnly: true });

  it("scopes update and delete to the category's team workspace", async () => {
    jest.mocked(getCategoryWorkspaceId).mockResolvedValue("ws-1");
    jest.mocked(updateCategory).mockResolvedValue({ ...category, name: "Sales" } as never);
    jest.mocked(getCategory).mockResolvedValue(category as never);
    jest.mocked(deleteCategory).mockResolvedValue(undefined);

    const updated = await tool(teamOnly(), "update_post_category").run({ categoryId: "cat-1", name: "Sales" });
    const deleted = await tool(teamOnly(), "delete_post_category").run({ categoryId: "cat-1" });

    expect(getCategoryWorkspaceId).toHaveBeenCalledWith("user", "cat-1");
    expect(updated.isError).toBeUndefined();
    expect(deleted.isError).toBeUndefined();
    expect(resolveMcpWorkspace).toHaveBeenCalledWith(expect.anything(), "ws-1", false);
  });

  it("still refuses a team-only token for a Personal category", async () => {
    jest.mocked(getCategoryWorkspaceId).mockResolvedValue(null);

    const result = await tool(teamOnly(), "update_post_category").run({ categoryId: "cat-1", name: "Sales" });

    expect(result.isError).toBe(true);
    expect(updateCategory).not.toHaveBeenCalled();
  });

  it("reports an unknown or inaccessible category the same way", async () => {
    jest.mocked(getCategoryWorkspaceId).mockRejectedValue(new NotFoundError("Category not found"));

    const result = await tool(teamOnly(), "delete_post_category").run({ categoryId: "someone-elses" });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain("Category not found");
    expect(deleteCategory).not.toHaveBeenCalled();
  });
});

describe("result text", () => {
  it("reports each platform's time, the single post id and the category when creating", async () => {
    jest.mocked(createPost).mockResolvedValue({
      kind: "post",
      message: "Launch",
      postingMode: "schedule",
      mediaCount: 0,
      post: {
        id: "post-1",
        status: "scheduled",
        accountIds: ["x-1", "bluesky-1"],
        scheduledFor: "2099-01-05T09:00:00.000Z",
        publishedAt: null,
        quotePostId: null,
        category: { id: "cat-1", name: "Promos", color: "blue" },
        accountSchedules: [
          { accountId: "x-1", platform: "x", scheduledFor: "2099-01-05T09:00:00.000Z" },
          { accountId: "bluesky-1", platform: "bluesky", scheduledFor: "2099-01-05T10:00:00.000Z" },
        ],
      },
      nextSlot: {
        timeZone: "UTC",
        platforms: [
          {
            platform: "x",
            scheduledFor: "2099-01-05T09:00:00.000Z",
            localTime: "2099-01-05 09:00",
            source: "account",
          },
          {
            platform: "bluesky",
            scheduledFor: "2099-01-05T10:00:00.000Z",
            localTime: "2099-01-05 10:00",
            source: "general",
          },
        ],
      },
      postingResults: [],
      summary: { accountCount: 2, mediaCount: 0, threadSegmentCount: 0, scheduledCount: 2, draftCount: 0 },
    } as never);

    const result = await tool(register({ bigBangEnabled: true }), "create_post").run({
      message: "Launch",
      accountIds: ["x-1", "bluesky-1"],
      postingMode: "next_slot",
    });

    const text = result.content[0].text;
    expect(text).toContain("Scheduled one post (ID post-1)");
    expect(text).toContain("different times per platform");
    expect(text).toContain("Category: Promos (ID cat-1)");
    expect(text).toContain("- X (Twitter): 2099-01-05 09:00");
    expect(text).toContain("- Bluesky: 2099-01-05 10:00");
    expect(createPost).toHaveBeenCalledWith(
      "user",
      expect.objectContaining({ postingMode: "next_slot" }),
      undefined,
      expect.objectContaining({ bigBangEnabled: true }),
    );
  });

  it("lists the schedule with platform-labelled slots and one line per staggered time", async () => {
    const entry = {
      isPast: false,
      errorMessage: null,
      localTime: "9:00 AM",
    };
    jest.mocked(getSchedule).mockResolvedValue({
      kind: "schedule",
      view: "day",
      anchorDate: "2099-01-05",
      timeZone: "UTC",
      periodLabel: "Monday, January 5, 2099",
      summary: { openSlotCount: 1, scheduledCount: 2, publishedCount: 0, failedCount: 0, pastCount: 0 },
      days: [
        {
          date: "2099-01-05",
          inPeriod: true,
          entries: [
            {
              ...entry,
              id: "post:p@1",
              kind: "post",
              at: "2099-01-05T09:00:00.000Z",
              postId: "p",
              message: "Launch",
              status: "scheduled",
              platforms: ["x"],
            },
            {
              ...entry,
              id: "post:p@2",
              kind: "post",
              at: "2099-01-05T10:00:00.000Z",
              postId: "p",
              message: "Launch",
              status: "scheduled",
              platforms: ["bluesky"],
            },
            {
              ...entry,
              id: "slot:x",
              kind: "slot",
              at: "2099-01-05T11:00:00.000Z",
              postId: null,
              message: null,
              status: "open",
              platforms: ["x"],
            },
          ],
        },
      ],
    } as never);

    const advanced = await tool(register({ bigBangEnabled: true }), "get_schedule").run({
      view: "day",
      date: "2099-01-05",
      timeZone: "UTC",
      categoryId: "cat-1",
    });
    const text = advanced.content[0].text;
    expect(text).toContain("9:00 AM · post p · Launch · scheduled · X (Twitter)");
    expect(text).toContain("10:00 AM · post p · Launch · scheduled · Bluesky");
    expect(text).toContain("11:00 AM · Open slot · X (Twitter)");
    expect(getSchedule).toHaveBeenCalledWith(
      "user",
      expect.objectContaining({ categoryId: "cat-1" }),
      expect.objectContaining({ bigBangEnabled: true }),
    );

    const plain = await tool(register(), "get_schedule").run({ view: "day", date: "2099-01-05", timeZone: "UTC" });
    expect(plain.content[0].text.split("\n")).toHaveLength(1);
  });
});
