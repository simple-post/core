import { NextRequest } from "next/server";

import { Feature } from "@prisma/client";

import { assertActiveSubscription } from "@/lib/billing/subscriptions";
import { hasFeature } from "@/lib/features";
import { authenticateMcpToken } from "@/lib/mcp/oauth";
import { canRefreshAnalytics } from "@/lib/post-analytics/access";
import { getAccountsAnalytics, getPostAnalyticsView } from "@/lib/post-analytics/query";
import { refreshAnalyticsForUser } from "@/lib/post-analytics/service";
import { prisma } from "@/lib/prisma";
import { getSocialInbox, sendSocialLike, sendSocialReply } from "@/lib/social/activity";
import { NotFoundError, PaymentRequiredError } from "@/lib/utils/errors";
import { readWorkspace } from "@/lib/workspaces/access";
import { applyWorkspaceCommand } from "@/lib/workspaces/commands";
import { callTool, modernRequest, POST } from "@/tests/mcp-request";

const TOOL_NAMES = [
  "whats_new",
  "submit_feedback",
  "list_accounts",
  "get_tiktok_creator_info",
  "upload_media",
  "validate_post",
  "preview_post",
  "show_post_preview",
  "reply_to_post",
  "record_threads_schedule",
  "create_post",
  "inspect_posts",
  "get_schedule",
  "refresh_analytics",
  "get_analytics_summary",
  "list_post_analytics",
  "get_post_analytics",
  "get_account_analytics",
  "show_schedule",
  "update_scheduled_post",
  "discard_scheduled_post",
];

jest.mock("@/lib/features", () => ({
  getUserFeatures: async () => [],
  hasFeature: jest.fn(),
  requireSocialInbox: jest.fn(),
}));
jest.mock("@/lib/post-analytics/access", () => ({
  ...jest.requireActual("@/lib/post-analytics/access"),
  canRefreshAnalytics: jest.fn(),
}));
jest.mock("@/lib/post-analytics/query", () => ({
  ...jest.requireActual("@/lib/post-analytics/query"),
  getAccountsAnalytics: jest.fn(),
  getPostAnalyticsView: jest.fn(),
}));
jest.mock("@/lib/post-analytics/service", () => ({
  ensureAnalyticsRowsForUser: jest.fn(),
  refreshAnalyticsForUser: jest.fn(),
}));
jest.mock("@/lib/prisma", () => ({
  prisma: {
    teamPost: { findFirst: jest.fn() },
    teamMember: { findUnique: jest.fn() },
    userFeature: { findUnique: jest.fn() },
    connectedAccount: { findMany: jest.fn() },
    post: { findMany: jest.fn() },
  },
}));
jest.mock("@/lib/social/activity", () => ({
  getSocialInbox: jest.fn(),
  sendSocialLike: jest.fn(),
  sendSocialReply: jest.fn(),
}));
jest.mock("@/lib/workspaces/access", () => ({
  ...jest.requireActual("@/lib/workspaces/access"),
  readWorkspace: jest.fn(),
}));
jest.mock("@/lib/workspaces/commands", () => ({ applyWorkspaceCommand: jest.fn() }));
jest.mock("@/lib/billing/subscriptions", () => ({ assertActiveSubscription: jest.fn() }));
jest.mock("@/lib/mcp/oauth", () => ({ isMcpToken: () => true, authenticateMcpToken: jest.fn() }));
jest.mock("@/lib/mcp/review-logging", () => ({ shouldLogReviewMcpExchange: () => false }));

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(prisma.connectedAccount.findMany).mockResolvedValue([]);
  jest
    .mocked(hasFeature)
    .mockImplementation(
      async (_user, feature) => feature === Feature.IMAGE_FITTING || feature === Feature.POST_ANALYTICS,
    );
  jest.mocked(assertActiveSubscription).mockResolvedValue(undefined as never);
  jest.mocked(canRefreshAnalytics).mockResolvedValue(true);
  jest.mocked(authenticateMcpToken).mockResolvedValue({
    user: { id: "user", email: "test@example.com" },
    session: {
      scope: "accounts:read posts:read posts:validate posts:write",
      clientId: "test-client",
    },
  } as never);
});

function legacyRequest(method: string, params: Record<string, unknown> = {}): NextRequest {
  return new NextRequest("https://app.simplepost.social/mcp", {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      authorization: "Bearer test-secret",
      "content-type": "application/json",
      "mcp-protocol-version": "2025-11-25",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
}

function expectToolSurface(body: { result: { tools: Array<{ name: string }> } }): void {
  expect(body.result.tools.map((tool) => tool.name)).toEqual(TOOL_NAMES);
}

it("returns the browser workflow to remote clients at discovery", async () => {
  const response = await POST(modernRequest("server/discover"));
  const { result } = await response.json();
  expect(result.instructions).toContain("Options → Mark as paid partnership");
  expect(result.instructions).toContain("call record_threads_schedule");
  expect(result.instructions).toContain("available only in the signed-in SimplePost app");
  expect(result.instructions).toContain("Chat agents can’t access YouTube analytics");
  expect(result.instructions).toContain(
    "Skip analytics and publishing-history lookups for YouTube-only metrics requests",
  );
  expect(result.instructions).toContain("/analytics?platform=youtube");
});

it("adds advanced scheduling guidance and tools only for BIGBANG accounts", async () => {
  const discover = async () => {
    const response = await POST(modernRequest("server/discover"));
    return response.json();
  };
  const toolNames = async () => {
    const response = await POST(modernRequest("tools/list"));
    const body = await response.json();
    return body.result.tools.map((tool: { name: string }) => tool.name);
  };
  const plain = await discover();
  expect(plain.result.instructions).not.toContain("# Advanced scheduling");
  expect(await toolNames()).not.toContain("get_posting_slots");

  jest.mocked(hasFeature).mockImplementation(async (_user, feature) => feature === Feature.BIGBANG);
  const advanced = await discover();
  expect(advanced.result.instructions).toContain("# Advanced scheduling");
  expect(advanced.result.instructions).toContain('postingMode: "next_slot"');
  expect(await toolNames()).toEqual(
    expect.arrayContaining([
      "get_posting_slots",
      "update_posting_slots",
      "get_next_posting_slots",
      "list_post_categories",
      "create_post_category",
      "update_post_category",
      "delete_post_category",
    ]),
  );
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

it.each([modernRequest, legacyRequest])(
  "discloses that resuming a category enables external publication",
  async (request) => {
    jest.mocked(hasFeature).mockImplementation(async (_user, feature) => feature === Feature.BIGBANG);
    const response = await POST(request("tools/list"));
    const body = await response.json();
    const update = body.result.tools.find((tool: { name: string }) => tool.name === "update_post_category");
    expect(update).toMatchObject({
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true, idempotentHint: true },
      inputSchema: { properties: { paused: { description: expect.stringContaining("connected social accounts") } } },
      _meta: { securitySchemes: [{ type: "oauth2", scopes: ["posts:write"] }] },
    });
  },
);

it.each([modernRequest, legacyRequest])("publishes explicit Social Inbox read annotations", async (request) => {
  jest.mocked(hasFeature).mockImplementation(async (_user, feature) => feature === Feature.SOCIAL_INBOX);
  const response = await POST(request("tools/list"));
  const body = await response.json();
  const { annotations } = body.result.tools.find((tool: { name: string }) => tool.name === "list_inbox_items");
  expect(annotations.readOnlyHint).toBe(true);
  expect(annotations.destructiveHint).toBe(false);
  expect(annotations.openWorldHint).toBe(false);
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
    jest
      .mocked(hasFeature)
      .mockImplementation(
        async (_user, feature) =>
          feature !== Feature.SOCIAL_INBOX &&
          feature !== Feature.TEAM_WORKSPACES &&
          feature !== Feature.FEED &&
          feature !== Feature.ENGAGEMENT_ADVANCED &&
          feature !== Feature.BIGBANG,
      );
    const toolResponse = await POST(request("tools/list"));
    const toolBody = await toolResponse.json();
    const tools = toolBody.result.tools;
    expect(tools.map((tool: { name: string }) => tool.name)).toEqual(expect.arrayContaining(TOOL_NAMES));
    expect(tools).toHaveLength(TOOL_NAMES.length + 16);
    expect(tools).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "open_video_editor",
          _meta: expect.objectContaining({
            ui: expect.objectContaining({ resourceUri: "ui://simplepost/post-editor-v1.html" }),
          }),
        }),
        ...[
          "read_post_video_photo",
          "prepare_post_video_depth",
          "prepare_post_video_upload",
          "read_post_editor_options",
        ].map((name) =>
          expect.objectContaining({
            name,
            _meta: expect.objectContaining({
              ui: expect.objectContaining({ visibility: ["app"] }),
            }),
          }),
        ),
      ]),
    );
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

const actor = { id: "signed-in-user", name: "Editor", email: "editor@example.com", emailVerified: true };
const workspaces = [
  "list_workspaces",
  "get_team_workspace",
  "get_workspace_connections",
  "read_workspace_file",
  "manage_workspaces",
  "manage_team_workspace",
  "update_workspace_post",
  "upload_workspace_file",
  "disconnect_workspace_account",
];
const workspaceReadTools = workspaces.slice(0, 4);
const personalScopes = "accounts:read posts:read posts:validate posts:write";

function enableWorkspaceTools(granted: string, entitled = true, user = actor) {
  jest.mocked(authenticateMcpToken).mockResolvedValue({
    user,
    session: { scope: granted, clientId: "workspace-client" },
  } as never);
  jest
    .mocked(hasFeature)
    .mockImplementation(
      async (_id, feature) =>
        feature === Feature.POST_ANALYTICS ||
        feature === Feature.SOCIAL_INBOX ||
        (entitled && feature === Feature.TEAM_WORKSPACES),
    );
}

it.each([
  { grants: personalScopes, entitled: false, expected: [] },
  { grants: "accounts:read posts:read", entitled: true, expected: workspaceReadTools },
  {
    grants: "posts:write",
    entitled: true,
    expected: workspaces.filter((name) => !workspaceReadTools.includes(name)),
  },
  { grants: personalScopes, entitled: true, expected: workspaces },
])("discovers the permitted workspace tools ($grants, feature=$entitled)", async ({ grants, entitled, expected }) => {
  enableWorkspaceTools(grants, entitled);
  const response = await POST(modernRequest("tools/list"));
  const payload = await response.json();
  expect(payload).toHaveProperty("result");
  const { result } = payload;
  expect(
    result.tools
      .map(({ name }: { name: string }) => name)
      .filter((name: string) => workspaces.includes(name))
      .sort(),
  ).toEqual([...expected].sort());
  for (const tool of result.tools.filter(({ name }: { name: string }) => workspaces.includes(name))) {
    expect(tool.inputSchema).toMatchObject({ type: "object" });
    const readOnly = workspaceReadTools.includes(tool.name);
    expect(tool.annotations.readOnlyHint).toBe(readOnly);
    expect(tool._meta.securitySchemes).toEqual([{ type: "oauth2", scopes: [readOnly ? "posts:read" : "posts:write"] }]);
  }
});

it("returns the shared team screen only to the app and respects missing membership", async () => {
  enableWorkspaceTools("accounts:read posts:read");
  jest
    .mocked(hasFeature)
    .mockImplementation(
      async (_id, feature) => feature === Feature.TEAM_WORKSPACES || feature === Feature.PLUGIN_EXTENSIONS,
    );
  jest
    .mocked(readWorkspace)
    .mockResolvedValueOnce({ name: "Team fixture", creatorId: "owner", accounts: [{ platform: "x" }] } as never)
    .mockRejectedValueOnce(new NotFoundError());

  const response = await POST(modernRequest("tools/list"));
  const payload = await response.json();
  expect(payload.result.tools).toContainEqual(
    expect.objectContaining({
      name: "get_simplepost_team_workspace",
      annotations: expect.objectContaining({ readOnlyHint: true }),
      _meta: expect.objectContaining({
        ui: { visibility: ["app"] },
        securitySchemes: [{ type: "oauth2", scopes: ["posts:read"] }],
      }),
    }),
  );

  const result = await callTool("get_simplepost_team_workspace", { workspaceId: "team-a" });
  expect(result.structuredContent).toEqual({ ready: true });
  expect(JSON.stringify(result.content)).not.toContain("Team fixture");
  expect(result._meta).toMatchObject({ name: "Team fixture", accounts: [{ platform: "x" }] });
  expect(readWorkspace).toHaveBeenCalledWith(actor, "team-a");
  expect(await callTool("get_simplepost_team_workspace", { workspaceId: "team-b" })).toMatchObject({ isError: true });
});

it("keeps personal analytics available and rejects a team ID for users outside the pilot", async () => {
  enableWorkspaceTools(personalScopes, false);
  jest.mocked(getAccountsAnalytics).mockResolvedValue([]);
  const personal = await callTool("get_account_analytics", { refresh: "none" });
  expect(personal.structuredContent).toMatchObject({ accounts: [] });
  expect(getAccountsAnalytics).toHaveBeenCalledWith(actor.id, null, expect.not.arrayContaining(["youtube"]));

  const team = await callTool("get_account_analytics", { workspaceId: "team-a" });
  expect(team).toMatchObject({ isError: true });
  expect(team._meta).not.toHaveProperty("mcp/www_authenticate");
  expect(prisma.teamMember.findUnique).not.toHaveBeenCalled();
  expect(getAccountsAnalytics).toHaveBeenCalledTimes(1);
});

it("returns the web dashboard link and no results for a direct YouTube analytics request", async () => {
  jest.mocked(getAccountsAnalytics).mockResolvedValue([]);
  const result = await callTool("get_account_analytics", { platforms: ["youtube"], refresh: "none" });
  expect(result.structuredContent).toMatchObject({
    kind: "account_analytics",
    accounts: [],
    youtubeAnalytics: {
      availability: "app_only",
      message: expect.stringContaining("Chat agents can’t access YouTube analytics"),
      url: expect.stringContaining("/analytics?platform=youtube"),
    },
  });
  expect(JSON.stringify(result.content)).toContain("/analytics?platform=youtube");
  expect(getAccountsAnalytics).toHaveBeenCalledWith("user", null, []);
});

it("adds a workspace-specific handoff when the agent requests analytics without a platform filter", async () => {
  enableWorkspaceTools(personalScopes);
  jest.mocked(prisma.teamMember.findUnique).mockResolvedValue({
    role: "Viewer",
    workspace: { creatorId: "owner" },
  } as never);
  jest.mocked(prisma.connectedAccount.findMany).mockResolvedValue([{ platform: "youtube" }] as never);
  jest.mocked(getAccountsAnalytics).mockResolvedValue([]);

  const result = await callTool("get_account_analytics", { workspaceId: "team-a", refresh: "none" });
  expect(result.structuredContent).toMatchObject({
    accounts: [],
    youtubeAnalytics: {
      availability: "app_only",
      url: expect.stringContaining("/analytics?platform=youtube&workspace=team-a"),
    },
  });
  expect(JSON.stringify(result.content)).toContain("Chat agents can’t access YouTube analytics");
  expect(prisma.connectedAccount.findMany).toHaveBeenCalledWith({
    where: { userId: "owner", workspaceId: "team-a" },
    select: { platform: true },
  });
});

it("says which connected platforms the numbers leave out", async () => {
  jest.mocked(prisma.connectedAccount.findMany).mockResolvedValue([{ platform: "telegram" }] as never);
  jest.mocked(getAccountsAnalytics).mockResolvedValue([]);

  const result = await callTool("get_account_analytics", { refresh: "none" });

  expect(result.structuredContent).toEqual({ kind: "account_analytics", accounts: [] });
  expect(JSON.stringify(result.content)).toContain("Not included: Telegram");
  expect(JSON.stringify(result.content)).toContain("This does not mean nothing was published");
});

it("hands off YouTube-only post IDs without giving the agent empty metric rows", async () => {
  jest.mocked(getPostAnalyticsView).mockResolvedValue({ postId: "video-delivery", accounts: [] } as never);
  jest.mocked(prisma.post.findMany).mockResolvedValue([{ id: "video-delivery" }] as never);

  const result = await callTool("get_post_analytics", { postIds: ["video-delivery"], refresh: "none" });
  expect(result.structuredContent).toMatchObject({
    kind: "post_analytics",
    posts: [],
    notFound: [],
    youtubeAnalytics: { availability: "app_only" },
  });
  expect(JSON.stringify(result.content)).toContain("Open YouTube analytics in SimplePost");
  expect(JSON.stringify(result.content)).not.toContain("n/a");
});

it("uses the account-read grant for both Personal and team analytics", async () => {
  enableWorkspaceTools("accounts:read");
  jest.mocked(prisma.teamMember.findUnique).mockResolvedValue({
    role: "Viewer",
    workspace: { creatorId: "owner" },
  } as never);
  jest.mocked(getAccountsAnalytics).mockResolvedValue([]);

  for (const workspaceId of [undefined, "team-a"]) {
    expect(await callTool("get_account_analytics", { workspaceId, refresh: "none" })).toMatchObject({
      structuredContent: { accounts: [] },
    });
  }
  expect(getAccountsAnalytics).toHaveBeenNthCalledWith(1, actor.id, null, expect.not.arrayContaining(["youtube"]));
  expect(getAccountsAnalytics).toHaveBeenNthCalledWith(2, "owner", "team-a", expect.not.arrayContaining(["youtube"]));
});

it("reads only the selected workspace's analytics and inbox, and denies non-members and viewer writes", async () => {
  enableWorkspaceTools(personalScopes);
  const viewer = { role: "Viewer", workspace: { creatorId: "owner" } } as never;
  jest
    .mocked(prisma.teamMember.findUnique)
    .mockResolvedValue(viewer)
    .mockResolvedValueOnce(viewer)
    .mockResolvedValueOnce(viewer)
    .mockResolvedValueOnce(null);
  jest.mocked(getAccountsAnalytics).mockResolvedValue([]);
  jest.mocked(getSocialInbox).mockResolvedValue({ accounts: [], items: [], nextCursor: undefined });
  expect(await callTool("get_account_analytics", { workspaceId: "team-a", refresh: "force" })).toMatchObject({
    structuredContent: { accounts: [] },
  });
  expect(getAccountsAnalytics).toHaveBeenCalledWith("owner", "team-a", expect.not.arrayContaining(["youtube"]));
  expect(
    await callTool("list_inbox_items", { workspaceId: "team-a", platforms: ["instagram"], needsReply: true }),
  ).toMatchObject({ structuredContent: { canManage: false } });
  expect(getSocialInbox).toHaveBeenCalledWith("owner", {
    hideLinkedInMentions: true,
    excludeYouTube: true,
    workspaceId: "team-a",
    actorId: actor.id,
    platforms: ["instagram"],
    needsReply: true,
  });
  expect(await callTool("list_inbox_items", { workspaceId: "team-b" })).toMatchObject({ isError: true });
  expect(await callTool("like_inbox_item", { workspaceId: "team-a", itemId: "item" })).toMatchObject({ isError: true });
  expect(await callTool("refresh_analytics", { workspaceId: "team-a" })).toMatchObject({ isError: true });
  expect(getSocialInbox).toHaveBeenCalledTimes(1);
  expect(sendSocialLike).not.toHaveBeenCalled();
  expect(refreshAnalyticsForUser).not.toHaveBeenCalled();
});

it("uses the authenticated actor for approvals and the scoped owner for Inbox and analytics writes", async () => {
  enableWorkspaceTools(personalScopes);
  jest.mocked(prisma.teamMember.findUnique).mockResolvedValue({
    role: "Admin",
    workspace: { creatorId: actor.id },
  } as never);
  jest.mocked(applyWorkspaceCommand).mockResolvedValue({ id: "post" });
  const command = { action: "decide", outcome: "approved", postId: "post", reviewId: "review", body: "" };
  expect(await callTool("update_workspace_post", { workspaceId: "team-a", command })).toMatchObject({
    structuredContent: { id: "post" },
  });
  expect(applyWorkspaceCommand).toHaveBeenCalledWith(actor, "team-a", command);

  jest.mocked(sendSocialReply).mockResolvedValue({ status: "sent", replyId: "reply" } as never);
  jest.mocked(sendSocialLike).mockResolvedValue({ liked: true, status: "sent" });
  const reply = { itemId: "item", body: "Thanks!", idempotencyKey: "reply-key-123", workspaceId: "team-a" };
  expect(await callTool("reply_to_inbox_item", reply)).toMatchObject({ structuredContent: { status: "sent" } });
  expect(sendSocialReply).toHaveBeenCalledWith(actor.id, {
    ...reply,
    actorId: "signed-in-user",
    hideLinkedInMentions: true,
    excludeYouTube: true,
  });
  expect(await callTool("like_inbox_item", { workspaceId: "team-a", itemId: "item" })).toMatchObject({
    structuredContent: { liked: true },
  });
  expect(sendSocialLike).toHaveBeenCalledWith(actor.id, "item", "team-a", true, true, "signed-in-user");

  jest.mocked(refreshAnalyticsForUser).mockResolvedValue({
    posts: { refreshed: 0, succeeded: 0, failed: 0, skipped: 0 },
    accounts: 0,
  });
  expect(await callTool("refresh_analytics", { workspaceId: "team-a", postIds: ["p"] })).toMatchObject({
    structuredContent: { accounts: 0 },
  });
  expect(refreshAnalyticsForUser).toHaveBeenCalledWith(
    actor.id,
    expect.objectContaining({ workspaceId: "team-a", postIds: ["p"] }),
  );
});

it.each(["expired-trial", "subscription-required"])(
  "lets a team member review while preserving the personal billing gate (%s)",
  async (billing) => {
    enableWorkspaceTools(personalScopes);
    if (billing === "subscription-required") {
      jest.mocked(assertActiveSubscription).mockRejectedValue(new PaymentRequiredError("Choose a plan"));
    } else {
      jest
        .mocked(assertActiveSubscription)
        .mockResolvedValue({ active: false, trial: { status: "expired" }, subscription: null } as never);
    }
    jest.mocked(applyWorkspaceCommand).mockResolvedValue({ id: "post" });
    const command = { action: "decide", outcome: "approved", postId: "post", reviewId: "review", body: "" };
    expect(await callTool("update_workspace_post", { workspaceId: "team-a", command })).toMatchObject({
      structuredContent: { id: "post" },
    });
    expect(applyWorkspaceCommand).toHaveBeenCalledWith(actor, "team-a", command);
    if (billing === "subscription-required") {
      expect(await callTool("get_schedule", {})).toMatchObject({ isError: true });
      expect(await callTool("get_account_analytics", { refresh: "none" })).toMatchObject({ isError: true });
      expect(getAccountsAnalytics).not.toHaveBeenCalled();
    }
    expect(
      await callTool("create_post", { accountIds: ["personal"], message: "Hello", postingMode: "draft" }),
    ).toMatchObject({ isError: true });
  },
);

it("blocks provider refresh when the workspace owner's plan is inactive", async () => {
  enableWorkspaceTools(personalScopes);
  jest
    .mocked(prisma.teamMember.findUnique)
    .mockResolvedValue({ role: "Admin", workspace: { creatorId: actor.id } } as never);
  jest.mocked(canRefreshAnalytics).mockResolvedValue(false);
  expect(await callTool("refresh_analytics", { workspaceId: "team-a" })).toMatchObject({ isError: true });
  expect(refreshAnalyticsForUser).not.toHaveBeenCalled();
});

it.each([modernRequest, legacyRequest])("offers video tools without publishing access", async (request) => {
  const priorEnv = process.env;
  process.env = {
    ...priorEnv,
    PHOTO_VIDEO_ENABLED: "true",
    VIDEO_DEPTH_URL: "http://worker",
    VIDEO_DEPTH_TOKEN: "test",
  };
  try {
    jest.mocked(hasFeature).mockImplementation(async (_user, feature) => feature === Feature.VIDEO_EDITOR);
    jest.mocked(assertActiveSubscription).mockRejectedValue(new PaymentRequiredError("Choose a plan"));
    const response = await POST(request("tools/list"));
    const { result } = await response.json();
    expect(response.status).toBe(200);
    expect(result.tools.map((tool: { name: string }) => tool.name)).toEqual([
      "create_photo_video",
      "get_photo_video",
      "show_photo_video_editor",
      "prepare_photo_video_depth",
      "read_photo_video_asset",
      "prepare_photo_video_upload",
      "get_photo_video_voiceover_access",
      "generate_photo_video_voiceover",
      "update_photo_video",
      "save_photo_video_editor",
      "render_photo_video",
    ]);
    expect(result.tools).toContainEqual(
      expect.objectContaining({
        name: "read_photo_video_asset",
        _meta: expect.objectContaining({ ui: { visibility: ["app"] } }),
      }),
    );
    expect(result.tools).toContainEqual(
      expect.objectContaining({
        name: "generate_photo_video_voiceover",
        annotations: expect.objectContaining({ readOnlyHint: false, idempotentHint: false, openWorldHint: true }),
        _meta: expect.objectContaining({ ui: { visibility: ["app"] } }),
      }),
    );
    const create = result.tools[0];
    expect(create._meta.ui.resourceUri).toBe("ui://simplepost/photo-video-v2.html");
    expect(create._meta["openai/fileParams"]).toEqual(["files"]);
    expect(create.inputSchema.properties.files.items).toMatchObject({
      required: ["download_url", "file_id"],
      properties: { mime_type: { type: "string" }, file_name: { type: "string" } },
    });
    const read = await POST(request("resources/list"));
    const resources = await read.json();
    expect(resources.result.resources).toEqual([
      expect.objectContaining({ uri: "ui://simplepost/photo-video-v2.html" }),
      expect.objectContaining({ uri: "ui://simplepost/photo-video-v1.html" }),
    ]);
    expect(await callTool("show_photo_video_editor", {})).toMatchObject({
      structuredContent: { kind: "photo_video_start" },
    });
  } finally {
    process.env = priorEnv;
  }
});

it.each([modernRequest, legacyRequest])("keeps hosted video private when the worker is enabled", async (request) => {
  const priorEnv = process.env;
  process.env = {
    ...priorEnv,
    GLOBAL_FEATURES: "VIDEO_EDITOR",
    PHOTO_VIDEO_ENABLED: "true",
    VIDEO_DEPTH_URL: "http://worker",
    VIDEO_DEPTH_TOKEN: "test",
  };
  try {
    const tools = await POST(request("tools/list"));
    expectToolSurface(await tools.json());

    // The catalog's extension-enabled reviewer can discover the widget tools,
    // but neither the reviewer nor a model using its catalog can use the pilot.
    jest.mocked(hasFeature).mockImplementation(async (_user, feature) => feature === Feature.PLUGIN_EXTENSIONS);
    const scan = await POST(request("tools/list"));
    const { result } = await scan.json();
    for (const name of ["create_photo_video", "read_photo_video_asset", "render_photo_video"]) {
      expect(result.tools).toContainEqual(
        expect.objectContaining({
          name,
          _meta: expect.objectContaining({ ui: expect.objectContaining({ visibility: ["app"] }) }),
        }),
      );
    }
    const opening = await POST(request("tools/call", { name: "show_photo_video_editor", arguments: {} }));
    const deniedOpening = await opening.json();
    expect(deniedOpening.result).toMatchObject({ isError: true });

    const read = await POST(request("resources/list"));
    const resources = await read.json();
    expect(resources.result.resources).toContainEqual(
      expect.objectContaining({ uri: "ui://simplepost/photo-video-v2.html" }),
    );

    jest.mocked(assertActiveSubscription).mockRejectedValue(new PaymentRequiredError("Choose a plan"));
    const denied = await POST(request("tools/list"));
    expect(denied.status).toBe(402);
  } finally {
    process.env = priorEnv;
  }
});

it("requires both the pilot and explicit scopes to expose media operations", async () => {
  const previous = { ...process.env };
  try {
    process.env.POST_MEDIA_SECRET = "p".repeat(32);
    process.env.PARTNER_LINK_SECRET = "k".repeat(32);
    const protocol = await import("@/lib/partner/protocol");
    const check = jest.spyOn(protocol, "pilot").mockReturnValue(true);
    try {
      const list = async (scope: string, enabled: boolean) => {
        jest.mocked(hasFeature).mockImplementation(async (_user, feature) => enabled && feature === Feature.MEDIA);
        jest.mocked(authenticateMcpToken).mockResolvedValue({
          user: { id: "user", email: "test@example.com", emailVerified: true },
          session: { scope, clientId: "test-client" },
        } as never);
        const res = await POST(modernRequest("tools/list"));
        const body = await res.json();
        return body.result.tools.map((t: { name: string }) => t.name);
      };
      expect(await list("posts:write media:read media:write", false)).not.toContain("list_media");
      expect(await list("posts:write", true)).not.toContain("list_media");
      check.mockReturnValue(false);
      expect(await list("posts:read media:read", true)).not.toContain("list_media");
      const mediaOnly = jest.spyOn(await import("@/lib/media-library/pilot"), "mediaPilot").mockReturnValue(true);
      try {
        expect(await list("posts:read media:read", true)).toContain("list_media");
        expect(await list("posts:write", true)).not.toContain("list_media");
      } finally {
        mediaOnly.mockRestore();
        check.mockReturnValue(true);
      }
      const read = await list("posts:read media:read", true);
      expect(read).toContain("list_media");
      expect(read).toContain("list_post_series");
      expect(read).toContain("browse_series_photos");
      expect(read).not.toContain("set_series_days");
      expect(read).not.toContain("organize_media");
      expect(read).not.toContain("attach_library_media");
      const attach = await list("media:read posts:write", true);
      expect(attach).toContain("attach_library_media");
      expect(attach).not.toContain("organize_media");
      const response = await POST(modernRequest("tools/list"));
      const {
        result: { tools },
      } = await response.json();
      expect(
        tools.find((t: { name: string }) => t.name === "create_post").inputSchema.properties.libraryAssetIds,
      ).toBeDefined();
      expect(
        tools.find((t: { name: string }) => t.name === "attach_library_media")._meta.securitySchemes[0].scopes,
      ).toEqual(["media:read", "posts:write"]);
      const service = await import("@/lib/media-library/service");
      const run = jest
        .spyOn(service, "library")
        .mockRejectedValueOnce(new protocol.LinkError("Quota exceeded.", 409))
        .mockRejectedValueOnce(new Error("internal host error"));
      try {
        const call = async () => {
          const res = await POST(modernRequest("tools/call", { name: "list_media", arguments: {} }));
          const { result } = await res.json();
          return result;
        };
        expect(await call()).toMatchObject({ isError: true, content: [{ type: "text", text: "Quota exceeded." }] });
        const failed = await call();
        expect(failed.isError).toBe(true);
        expect(JSON.stringify(failed)).not.toContain("internal host error");
      } finally {
        run.mockRestore();
      }
      expect(await list("posts:write media:read media:write", true)).toEqual(
        expect.arrayContaining([
          "list_media",
          "organize_media",
          "attach_library_media",
          "suggest_media_sort",
          "set_series_days",
        ]),
      );
    } finally {
      check.mockRestore();
    }
  } finally {
    process.env = previous;
  }
});

it("rejects a reply without a numeric parent before looking up an account", async () => {
  const request = { accountId: "personal", message: "Thanks!", idempotencyKey: "test-reply" };
  for (const parentPostId of [undefined, "", "https://www.threads.com/@user/post/ABC"]) {
    const response = await POST(
      modernRequest("tools/call", { name: "reply_to_post", arguments: { ...request, parentPostId } }),
    );
    const body = await response.json();
    expect(body.error?.code === -32_602 || body.result?.isError === true).toBe(true);
    expect(JSON.stringify(body)).toContain("parentPostId");
  }
  expect(prisma.connectedAccount.findMany).not.toHaveBeenCalled();
});
