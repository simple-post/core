import { NextRequest } from "next/server";

import { Feature } from "@prisma/client";

import { POST } from "@/app/mcp/route";
import { assertActiveSubscription } from "@/lib/billing/subscriptions";
import { hasFeature } from "@/lib/features";
import { authenticateMcpToken } from "@/lib/mcp/oauth";

const TOOL_NAMES = [
  "list_accounts",
  "get_tiktok_creator_info",
  "upload_media",
  "validate_post",
  "preview_post",
  "show_post_preview",
  "create_post",
  "inspect_posts",
  "get_schedule",
  "get_analytics_summary",
  "list_post_analytics",
  "get_post_analytics",
  "get_account_analytics",
  "show_schedule",
  "update_scheduled_post",
  "discard_scheduled_post",
];

jest.mock("@modelcontextprotocol/ext-apps/server", () => ({
  RESOURCE_MIME_TYPE: "text/html;profile=mcp-app",
  registerAppResource: (
    server: { registerResource: (...args: unknown[]) => unknown },
    name: string,
    uri: string,
    config: Record<string, unknown>,
    callback: (...args: unknown[]) => unknown,
  ) => server.registerResource(name, uri, config, callback),
  registerAppTool: (
    server: { registerTool: (...args: unknown[]) => unknown },
    name: string,
    config: Record<string, unknown>,
    callback: (...args: unknown[]) => unknown,
  ) => server.registerTool(name, config, callback),
}));
jest.mock("@/lib/features", () => ({ hasFeature: jest.fn() }));
jest.mock("@/lib/billing/subscriptions", () => ({ assertActiveSubscription: jest.fn() }));
jest.mock("@/lib/mcp/oauth", () => ({ isMcpToken: () => true, authenticateMcpToken: jest.fn() }));
jest.mock("@/lib/mcp/review-logging", () => ({ shouldLogReviewMcpExchange: () => false }));

beforeEach(() => {
  jest.clearAllMocks();
  jest
    .mocked(hasFeature)
    .mockImplementation(
      async (_user, feature) => feature === Feature.IMAGE_FITTING || feature === Feature.POST_ANALYTICS,
    );
  jest.mocked(assertActiveSubscription).mockResolvedValue(undefined as never);
  jest.mocked(authenticateMcpToken).mockResolvedValue({
    user: { id: "user", email: "test@example.com" },
    session: {
      scope: "accounts:read posts:read posts:validate posts:write",
      clientId: "test-client",
    },
  } as never);
});

function modernRequest(method: string): NextRequest {
  return new NextRequest("https://app.simplepost.social/mcp", {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      authorization: "Bearer test-secret",
      "content-type": "application/json",
      "mcp-method": method,
      "mcp-protocol-version": "2026-07-28",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": { name: "test-client", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
}

function legacyRequest(method: string): NextRequest {
  return new NextRequest("https://app.simplepost.social/mcp", {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      authorization: "Bearer test-secret",
      "content-type": "application/json",
      "mcp-protocol-version": "2025-11-25",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: {} }),
  });
}

function expectToolSurface(body: { result: { tools: Array<{ name: string }> } }): void {
  expect(body.result.tools.map((tool) => tool.name)).toEqual(TOOL_NAMES);
}

it("returns the browser workflow to remote clients at discovery", async () => {
  const response = await POST(modernRequest("server/discover"));
  expect(await response.json()).toMatchObject({
    result: { instructions: expect.stringContaining("Options → Mark as paid partnership") },
  });
});

it.each([modernRequest, legacyRequest])(
  "advertises the labeled Threads route before creating a post",
  async (request) => {
    const response = await POST(request("tools/list"));
    const body = await response.json();
    expect(body.result.tools.find((tool: { name: string }) => tool.name === "create_post")).toMatchObject({
      description: expect.stringContaining("signed-in Threads browser composer"),
    });
  },
);

it.each([
  { analytics: false, inbox: false },
  { analytics: true, inbox: false },
  { analytics: false, inbox: true },
  { analytics: true, inbox: true },
])("discovers private tools independently (analytics=$analytics, inbox=$inbox)", async ({ analytics, inbox }) => {
  jest
    .mocked(hasFeature)
    .mockImplementation(
      async (_user, feature) =>
        (analytics && feature === Feature.POST_ANALYTICS) || (inbox && feature === Feature.SOCIAL_INBOX),
    );
  const response = await POST(modernRequest("tools/list"));
  const body = await response.json();
  const names = body.result.tools.map((tool: { name: string }) => tool.name);
  expect(names.filter((name: string) => name.includes("analytics"))).toEqual(
    analytics ? TOOL_NAMES.filter((name) => name.includes("analytics")) : [],
  );
  expect(names.filter((name: string) => name.includes("inbox"))).toEqual(
    inbox ? ["list_inbox_items", "refresh_inbox", "reply_to_inbox_item", "like_inbox_item"] : [],
  );
});

it("publishes the complete tool surface over MCP 2026-07-28", async () => {
  const response = await POST(modernRequest("tools/list"));
  const body = await response.json();

  expect(response.status).toBe(200);
  expect(body).toMatchObject({ jsonrpc: "2.0", id: 1 });
  expectToolSurface(body);
  expect(body.result.tools.find((tool: { name: string }) => tool.name === "create_post")).toMatchObject({
    inputSchema: {
      type: "object",
      properties: {
        accountIds: { type: "array" },
        imageFit: { type: "string" },
        message: { type: "string" },
      },
    },
  });
});

it("keeps JSON responses and the complete tool surface for MCP 2025-11-25 clients", async () => {
  const response = await POST(legacyRequest("tools/list"));
  const body = await response.json();

  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("application/json");
  expectToolSurface(body);
});

it.each([modernRequest, legacyRequest])(
  "adds extensions without removing legacy tools or resource URIs",
  async (request) => {
    jest.mocked(hasFeature).mockImplementation(async (_user, feature) => feature !== Feature.SOCIAL_INBOX);
    const toolResponse = await POST(request("tools/list"));
    const toolBody = await toolResponse.json();
    const tools = toolBody.result.tools;
    expect(tools.map((tool: { name: string }) => tool.name)).toEqual(expect.arrayContaining(TOOL_NAMES));
    expect(tools).toHaveLength(TOOL_NAMES.length + 11);
    expect(
      tools.find((tool: { name: string }) => tool.name === "open_simplepost_workspace")._meta["openai/ui"].entrypoints,
    ).toEqual([{ type: "global" }]);
    const opener = tools.find((tool: { name: string }) => tool.name === "open_simplepost_workspace");
    expect(opener.inputSchema.required ?? []).toEqual([]);
    expect(opener.icons).toEqual([
      expect.objectContaining({
        mimeType: "image/svg+xml",
        src: expect.stringContaining("/simplepost-sidebar-sp-v1.svg"),
      }),
    ]);
    const resourceResponse = await POST(request("resources/list"));
    const resourceBody = await resourceResponse.json();
    const resources = resourceBody.result.resources;
    expect(resources.map((resource: { uri: string }) => resource.uri)).toEqual(
      expect.arrayContaining([
        "ui://simplepost/schedule-v1.html",
        "ui://simplepost/schedule-v2.html",
        "ui://simplepost/post-preview-v1.html",
        "ui://simplepost/workspace-v1.html",
        "ui://simplepost/post-editor-v1.html",
      ]),
    );
  },
);
