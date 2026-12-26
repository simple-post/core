import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { McpServer, type StandardSchemaWithJSON } from "@modelcontextprotocol/server";

import { submitAgentFeedback } from "@/lib/feedback/store";
import { FEEDBACK_INSTRUCTIONS, registerTools, WHATS_NEW_INSTRUCTIONS } from "@/lib/mcp/server";
import { listAccounts, listAccountsOutputSchema } from "@/lib/mcp/tools/accounts";
import { agentWhatsNewUnseen, getWhatsNew, markWhatsNewSeen } from "@/lib/whats-new/store";

jest.mock("@modelcontextprotocol/ext-apps/server", () => ({ registerAppTool: jest.fn() }));
jest.mock("@/lib/mcp/ui/resources", () => ({ registerMcpUiResources: jest.fn() }));
jest.mock("@/lib/feedback/store", () => ({ submitAgentFeedback: jest.fn() }));
jest.mock("@/lib/whats-new/store", () => ({
  getWhatsNew: jest.fn(),
  markWhatsNewSeen: jest.fn(),
  agentWhatsNewUnseen: jest.fn(),
}));
jest.mock("@/lib/mcp/tools/accounts", () => ({
  ...jest.requireActual("@/lib/mcp/tools/accounts"),
  listAccounts: jest.fn(),
}));
jest.mock("@/lib/analytics/tool-measurement", () => ({
  measureMcpTool: (_context: unknown, _name: string, run: () => unknown) => run(),
}));

type Registered = [unknown, string, Record<string, unknown>, (input: unknown, ctx: unknown) => Promise<unknown>];

function tools(context: Record<string, unknown>) {
  jest.mocked(registerAppTool).mockClear();
  registerTools(new McpServer({ name: "test", version: "1" }), { userId: "user-1", ...context });
  return jest.mocked(registerAppTool).mock.calls as unknown as Registered[];
}
const find = (calls: Registered[], name: string) => calls.find((call) => call[1] === name);

beforeEach(() => jest.clearAllMocks());

it.each([
  { scope: "accounts:read", allowed: [] },
  { scope: "posts:read", allowed: ["whats_new"] },
  { scope: "posts:read posts:write", allowed: ["whats_new", "submit_feedback"] },
  { scope: "posts:write", allowed: ["submit_feedback"] },
])("lists both tools and checks the grant when called ($scope)", async ({ scope, allowed }) => {
  jest.mocked(getWhatsNew).mockResolvedValue({ entries: [], unseenCount: 0, seenAt: null });
  jest.mocked(submitAgentFeedback).mockResolvedValue({ id: "fb-1", createdAt: new Date() });
  const calls = tools({ scope });
  for (const name of ["whats_new", "submit_feedback"]) {
    const result = (await find(calls, name)![3]({ category: "idea", message: "m", include_content: false }, {})) as {
      isError?: boolean;
      content: { text: string }[];
    };
    if (allowed.includes(name)) expect(result.isError).toBeUndefined();
    else {
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/posts:(read|write)/);
    }
  }
  expect(submitAgentFeedback).toHaveBeenCalledTimes(allowed.includes("submit_feedback") ? 1 : 0);
});

it("requires explicit approval in the submit_feedback description and marks it non-destructive", () => {
  const config = find(tools({ scope: "posts:read posts:write" }), "submit_feedback")![2];
  expect(config.description).toContain(
    "Only call this after you have shown the user the exact feedback text you will send and they explicitly approved it. Never call it on your own initiative.",
  );
  expect(config.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, openWorldHint: false });
  expect((config._meta as { securitySchemes: unknown }).securitySchemes).toEqual([
    { type: "oauth2", scopes: ["posts:write"] },
  ]);
  const schema = (config.inputSchema as StandardSchemaWithJSON)["~standard"].jsonSchema.input({
    target: "draft-2020-12",
  }) as { properties: Record<string, { maxLength?: number; default?: unknown }>; required: string[] };
  expect(schema.required.sort()).toEqual(["category", "message"]);
  expect(schema.properties.message.maxLength).toBe(2000);
  expect(schema.properties.include_content.default).toBe(false);
  expect(find(tools({ scope: "posts:read" }), "whats_new")![2].annotations).toMatchObject({ readOnlyHint: true });
  expect(find(tools({ scope: "posts:read" }), "whats_new")![2]._meta).toMatchObject({
    securitySchemes: [{ type: "oauth2", scopes: ["posts:read"] }],
  });
});

it("keeps feedback and news available after a trial ends and on team-only connections", () => {
  for (const context of [{ readOnly: true }, { teamOnly: true }]) {
    const calls = tools({ scope: "posts:read posts:write", ...context });
    expect(calls.map((call) => call[1])).toEqual(expect.arrayContaining(["whats_new", "submit_feedback"]));
  }
});

it("stores agent feedback without post content unless the user opted in", async () => {
  jest.mocked(submitAgentFeedback).mockResolvedValue({ id: "fb-1", createdAt: new Date() });
  const run = find(tools({ scope: "posts:write", uiLocale: "de", clientId: "client-1" }), "submit_feedback")![3];
  const result = (await run(
    {
      category: "missing_feature",
      message: "Please add Mastodon\u0000",
      context: { platform: "mastodon" },
      include_content: false,
      post_content: "draft text",
    },
    {},
  )) as { structuredContent: unknown };
  expect(submitAgentFeedback).toHaveBeenCalledWith("user-1", {
    category: "missing_feature",
    message: "Please add Mastodon",
    context: { platform: "mastodon", locale: "de", client: "client-1" },
    postContent: undefined,
  });
  expect(result.structuredContent).toEqual({
    id: "fb-1",
    received: true,
    category: "missing_feature",
    contentShared: false,
  });
  await run({ category: "bug", message: "m", include_content: true, post_content: "draft text" }, {});
  expect(jest.mocked(submitAgentFeedback).mock.calls[1][1].postContent).toBe("draft text");
});

it("returns unseen entries with agent hints and marks them seen for agents", async () => {
  jest.mocked(getWhatsNew).mockResolvedValue({
    entries: [
      {
        id: "a",
        date: "2026-12-10",
        title: "T",
        summary: "S",
        agentHint: "Hint A",
        importance: "major",
        unseen: true,
      },
      {
        id: "b",
        date: "2026-11-01",
        title: "T",
        summary: "S",
        agentHint: "Hint B",
        importance: "normal",
        unseen: false,
      },
    ],
    unseenCount: 1,
    seenAt: null,
  });
  const run = find(tools({ scope: "posts:read" }), "whats_new")![3];
  const result = (await run({}, {})) as { structuredContent: { entries: { id: string }[]; whats_new_unseen: number } };
  expect(result.structuredContent.entries.map((entry) => entry.id)).toEqual(["a"]);
  expect(result.structuredContent.whats_new_unseen).toBe(0);
  expect(getWhatsNew).toHaveBeenCalledWith("user-1", { surface: "agent", since: undefined, locale: undefined });
  expect(markWhatsNewSeen).toHaveBeenCalledWith("user-1", "agent");
});

it("tells agents to ask once, show the draft and mention news only after the task", () => {
  expect(FEEDBACK_INSTRUCTIONS).toMatch(/offer once per conversation/);
  expect(FEEDBACK_INSTRUCTIONS).toMatch(/only after an explicit yes/);
  expect(FEEDBACK_INSTRUCTIONS).toMatch(/Leave out post content unless the user agrees/);
  expect(WHATS_NEW_INSTRUCTIONS).toMatch(/Never before the task is done, never twice in a conversation/);
});

it("adds whats_new_unseen to list_accounts without changing the rest of its shape", async () => {
  const accounts = {
    kind: "accounts" as const,
    accounts: [],
    summary: { total: 0, platforms: [] },
    connectionLinks: [],
  };
  jest.mocked(listAccounts).mockResolvedValue(accounts);
  jest.mocked(agentWhatsNewUnseen).mockResolvedValue(2);
  const run = find(tools({ scope: "accounts:read posts:read" }), "list_accounts")![3];
  const result = (await run({}, {})) as { structuredContent: Record<string, unknown> };
  // Says why YouTube is missing, so an agent does not call a connected channel unconnected.
  const youtube = { publishing: "web_app_only", message: expect.stringContaining("YouTube") };
  expect(result.structuredContent).toEqual({ ...accounts, youtube, whats_new_unseen: 2 });
  expect(listAccountsOutputSchema.safeParse(result.structuredContent).success).toBe(true);
  // Without posts:read there is no whats_new tool, so no hint either.
  const narrow = find(tools({ scope: "accounts:read" }), "list_accounts")![3];
  expect(((await narrow({}, {})) as { structuredContent: Record<string, unknown> }).structuredContent).toEqual({
    ...accounts,
    youtube,
  });
});
