import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { McpServer, type StandardSchemaWithJSON } from "@modelcontextprotocol/server";

import {
  registerTools,
  SERVER_INSTRUCTIONS,
  IMAGE_FITTING_INSTRUCTIONS,
  FIRST_COMMENT_INSTRUCTIONS,
} from "@/lib/mcp/server";

jest.mock("@modelcontextprotocol/ext-apps/server", () => ({ registerAppTool: jest.fn() }));
jest.mock("@/lib/mcp/ui/resources", () => ({ registerMcpUiResources: jest.fn() }));

it.each([undefined, false, true])("advertises image fitting only with a grant (%s)", (enabled) => {
  jest.mocked(registerAppTool).mockClear();
  const server = new McpServer({ name: "test", version: "1" });
  registerTools(server, { userId: "user", imageFittingEnabled: enabled });
  const calls = jest.mocked(registerAppTool).mock.calls;
  for (const name of ["validate_post", "preview_post", "create_post", "update_scheduled_post"]) {
    const config = calls.find((call) => call[1] === name)![2];
    const schema = (config.inputSchema as StandardSchemaWithJSON)["~standard"].jsonSchema.input({
      target: "draft-2020-12",
    });
    expect(Object.hasOwn(schema.properties as object, "imageFit")).toBe(!!enabled);
    if (!enabled) expect(config.description).not.toContain("imageFit");
    if (name === "validate_post" || name === "preview_post") {
      // Both import media on every call, whatever the caller's grants are.
      expect(config.annotations?.readOnlyHint).toBe(false);
      expect(config.annotations?.idempotentHint).toBe(false);
    }
  }
  expect(SERVER_INSTRUCTIONS).not.toContain("imageFit");
  expect(IMAGE_FITTING_INSTRUCTIONS).toContain("imageFit");
});

it.each([undefined, false, true])("advertises first comment only with a BIGBANG grant (%s)", (enabled) => {
  jest.mocked(registerAppTool).mockClear();
  const server = new McpServer({ name: "test", version: "1" });
  registerTools(server, { userId: "user", bigBangEnabled: enabled });
  const calls = jest.mocked(registerAppTool).mock.calls;
  for (const name of ["validate_post", "preview_post", "create_post", "update_scheduled_post"]) {
    const config = calls.find((call) => call[1] === name)![2];
    const schema = (config.inputSchema as StandardSchemaWithJSON)["~standard"].jsonSchema.input({
      target: "draft-2020-12",
    });
    expect(Object.hasOwn(schema.properties as object, "firstComment")).toBe(!!enabled);
    if (!enabled) expect(config.description).not.toContain("first comment");
  }
  expect(SERVER_INSTRUCTIONS).not.toContain("firstComment");
  expect(FIRST_COMMENT_INSTRUCTIONS).toContain("firstComment");
});

it.each([
  { enabled: false, scope: "posts:read posts:write", expected: [] },
  { enabled: true, scope: "posts:read", expected: ["list_inbox_items"] },
  {
    enabled: true,
    scope: "posts:read posts:write",
    expected: ["list_inbox_items", "refresh_inbox", "reply_to_inbox_item", "like_inbox_item"],
  },
])("advertises inbox tools according to access and scope ($enabled, $scope)", ({ enabled, scope, expected }) => {
  jest.mocked(registerAppTool).mockClear();
  const server = new McpServer({ name: "test", version: "1" });
  registerTools(server, { userId: "user", socialInboxEnabled: enabled, scope });
  const inboxTools = jest
    .mocked(registerAppTool)
    .mock.calls.map((call) => call[1])
    .filter((name) => name.includes("inbox"));
  expect(inboxTools).toEqual(expected);
});

it.each([
  { feedEnabled: false, scope: "posts:read posts:write", readOnly: false, expected: [] },
  { feedEnabled: true, scope: "posts:read", readOnly: false, expected: ["get_feed_status"] },
  { feedEnabled: true, scope: "posts:read posts:write", readOnly: true, expected: ["get_feed_status"] },
  {
    feedEnabled: true,
    scope: "posts:read posts:write",
    readOnly: false,
    expected: ["get_feed_status", "add_feed_post"],
  },
])("advertises Feed tools by grant and scope ($feedEnabled, $scope, $readOnly)", ({ expected, ...context }) => {
  jest.mocked(registerAppTool).mockClear();
  registerTools(new McpServer({ name: "test", version: "1" }), { userId: "user", ...context });
  const names = jest
    .mocked(registerAppTool)
    .mock.calls.map((call) => call[1])
    .filter((name) => name.includes("feed") && !name.includes("feedback"));
  expect(names).toEqual(expected);
});

it("keeps the personal Feed out of team-only connections", () => {
  jest.mocked(registerAppTool).mockClear();
  registerTools(new McpServer({ name: "test", version: "1" }), { userId: "user", feedEnabled: true, teamOnly: true });
  expect(jest.mocked(registerAppTool).mock.calls.map((call) => call[1])).not.toContain("add_feed_post");
});

it.each([undefined, false, true])("advertises campaign links only with BIGBANG (%s)", (enabled) => {
  jest.mocked(registerAppTool).mockClear();
  const server = new McpServer({ name: "test", version: "1" });
  registerTools(server, { userId: "user", linkUtmEnabled: enabled });
  const calls = jest.mocked(registerAppTool).mock.calls;
  for (const name of ["validate_post", "preview_post", "create_post", "update_scheduled_post"]) {
    const config = calls.find((call) => call[1] === name)![2];
    const schema = (config.inputSchema as StandardSchemaWithJSON)["~standard"].jsonSchema.input({
      target: "draft-2020-12",
    });
    expect(Object.hasOwn(schema.properties as object, "utm")).toBe(!!enabled);
  }
  if (enabled) {
    expect(calls.find((call) => call[1] === "create_post")![2].description).toContain("utm");
  }
});

it("asks about unchecked TikTok interactions on every publishing tool", () => {
  jest.mocked(registerAppTool).mockClear();
  const server = new McpServer({ name: "test", version: "1" });
  registerTools(server, {
    userId: "user",
    teamWorkspacesEnabled: true,
    pluginExtensionsEnabled: true,
    workspaceActor: { id: "user", name: "Creator", email: "creator@example.com", emailVerified: true },
  });
  const calls = jest.mocked(registerAppTool).mock.calls;
  for (const name of ["create_post", "update_scheduled_post", "commit_post_editor_session", "update_workspace_post"]) {
    const description = calls.find((call) => call[1] === name)?.[2].description;
    expect(description).toContain("explicitly ask which available unchecked interactions");
    expect(description).toContain("wait for the user's answer");
  }
});
