jest.mock("@/lib/auth/auth", () => jest.requireActual("./support/mocks").authModule());
jest.mock("@/lib/oauth/credential-health", () => jest.requireActual("./support/mocks").credentialHealthModule());
jest.mock("@simple-post/sdk", () => jest.requireActual("./support/mocks").sdkModule());
jest.mock("next/server", () => jest.requireActual("./support/mocks").nextServerModule());
// The partner pilot is one hashed email; users with this prefix stand in for it.
jest.mock("@/lib/partner/protocol", () => ({
  ...jest.requireActual("@/lib/partner/protocol"),
  pilot: (user?: { email: string } | null) => Boolean(user?.email.startsWith("am-m-pilot")),
}));

import { prisma } from "@/lib/prisma";

import {
  ALL_FEATURES,
  blockNetwork,
  classify,
  classifyRest,
  createTeamWorkspace,
  listToolsOrStatus,
  MEDIA_SCOPES,
  rawToolCall,
  seedDailySlot,
  type ListedTool,
  type Outcome,
} from "./support/access-matrix";
import {
  connectAccount,
  createUser,
  FULL_SCOPE,
  futureAt,
  mintMcpToken,
  removeUsers,
  setFileEnv,
  web,
} from "./support/harness";

import type { Feature } from "@prisma/client";

// Deterministic environment: photo video and the partner Media service are configured; no global features.
setFileEnv({
  PHOTO_VIDEO_ENABLED: "true",
  VIDEO_DEPTH_URL: "http://127.0.0.1:9",
  VIDEO_DEPTH_TOKEN: "integration-depth-token",
  POST_MEDIA_SECRET: "integration-media-secret-0123456789abcdef",
  PARTNER_LINK_SECRET: "integration-partner-secret-0123456789abcdef",
  GLOBAL_FEATURES: undefined,
});

const OWNER = "am-m-owner";
const FAKE = "am-missing";
const UUID = "00000000-0000-4000-8000-000000000000";

type Billing = "trial" | "expired" | "teamOnly" | "videoOnly" | "none";
type Scenario = { id: string; billing: Billing; features: Feature[]; scope: string };

const SINGLE_FEATURES = [
  "BIGBANG",
  "SOCIAL_INBOX",
  "FEED",
  "POST_ANALYTICS",
  "PLUGIN_EXTENSIONS",
  "TEAM_WORKSPACES",
  "VIDEO_EDITOR",
] as const;

const SCENARIOS: Scenario[] = [
  { id: "trial-none-full", billing: "trial", features: [], scope: FULL_SCOPE },
  { id: "trial-all-full", billing: "trial", features: ALL_FEATURES, scope: FULL_SCOPE },
  { id: "trial-all-full-media", billing: "trial", features: ALL_FEATURES, scope: `${FULL_SCOPE} ${MEDIA_SCOPES}` },
  { id: "pilot-all-full", billing: "trial", features: ALL_FEATURES, scope: FULL_SCOPE },
  { id: "pilot-all-full-media", billing: "trial", features: ALL_FEATURES, scope: `${FULL_SCOPE} ${MEDIA_SCOPES}` },
  { id: "trial-all-read", billing: "trial", features: ALL_FEATURES, scope: "posts:read" },
  { id: "trial-all-read-validate", billing: "trial", features: ALL_FEATURES, scope: "posts:read posts:validate" },
  { id: "trial-all-accounts-read", billing: "trial", features: ALL_FEATURES, scope: "accounts:read posts:read" },
  ...SINGLE_FEATURES.map(
    (feature): Scenario => ({
      id: `trial-${feature.toLowerCase()}-full`,
      billing: "trial",
      features: [feature],
      scope: FULL_SCOPE,
    }),
  ),
  { id: "expired-none-full", billing: "expired", features: [], scope: FULL_SCOPE },
  { id: "expired-all-full", billing: "expired", features: ALL_FEATURES, scope: FULL_SCOPE },
  // No plan, member of a workspace owned by a user on a trial.
  { id: "teamonly-all-full", billing: "teamOnly", features: ALL_FEATURES, scope: FULL_SCOPE },
  { id: "teamonly-team-read", billing: "teamOnly", features: ["TEAM_WORKSPACES"], scope: "posts:read" },
  // No plan, photo video access (VIDEO_EDITOR with photo video configured and posts:write).
  { id: "videoonly-video-full", billing: "videoOnly", features: ["VIDEO_EDITOR"], scope: FULL_SCOPE },
  // No plan, no team or video access: refused before any tool runs.
  {
    id: "noplan-all-full",
    billing: "none",
    features: ALL_FEATURES.filter((feature) => feature !== "TEAM_WORKSPACES" && feature !== "VIDEO_EDITOR"),
    scope: FULL_SCOPE,
  },
];
const scenario = (id: string) => SCENARIOS.find((entry) => entry.id === id)!;

/** Partner Media and Simple Photo tools call the partner service on every path; they are checked by listing only. */
const PARTNER_TOOLS = new Set([
  "list_media",
  "prepare_library_upload",
  "complete_library_upload",
  "create_media_album",
  "organize_media",
  "suggest_media_sort",
  "preview_media_sort",
  "apply_media_sort",
  "undo_media_sort",
  "attach_library_media",
  "list_post_series",
  "browse_series_photos",
  "set_series_days",
  "create_post_series",
  "simple_photo_connection",
  "browse_simple_photo",
  "import_simple_photo",
]);

// ---------------------------------------------------------------------------
// Expectations
// ---------------------------------------------------------------------------

type Scope = "accounts:read" | "posts:read" | "posts:validate" | "posts:write";
/**
 * How a tool treats a team-only connection: `workspace` passes the workspace ID to the scope check,
 * `personal` asks for a plan, `none` skips the billing check.
 */
type Team = "workspace" | "personal" | "none";
type Rule = { scopes: Scope[]; team: Team; allowed: Outcome | ((s: Scenario) => Outcome) };

const R: Scope = "posts:read";
const W: Scope = "posts:write";
const V: Scope = "posts:validate";
const A: Scope = "accounts:read";
const rule = (scopes: Scope[], team: Team, allowed: Rule["allowed"]): Rule => ({ scopes, team, allowed });
const inTeam = (s: Scenario) => (s.billing === "teamOnly" ? "ok" : "not_found");
const video = (outcome: Outcome) => (s: Scenario) => (s.features.includes("VIDEO_EDITOR") ? outcome : "forbidden");

/**
 * Required scopes and the outcome of the minimal arguments once every gate passes. Workspace tools
 * and photo video tools are listed only for scopes that can use them, so their scope list is empty.
 */
const TOOL_RULES: Record<string, Rule> = {
  // Team workspaces
  list_workspaces: rule([], "none", "ok"),
  get_team_workspace: rule([], "none", inTeam),
  get_simplepost_team_workspace: rule([], "none", inTeam),
  get_workspace_connections: rule([], "none", inTeam),
  read_workspace_file: rule([], "none", "not_found"),
  manage_workspaces: rule([], "none", "not_found"),
  manage_team_workspace: rule([], "none", "not_found"),
  update_workspace_post: rule([], "none", "not_found"),
  disconnect_workspace_account: rule([], "none", "not_found"),
  upload_workspace_file: rule([], "none", "not_found"),
  // News and feedback
  whats_new: rule([R], "none", "ok"),
  submit_feedback: rule([W], "none", "ok"),
  // Plugin extensions
  open_simplepost_workspace: rule([R, A], "none", "ok"),
  get_simplepost_workspace: rule([R, A], "none", "ok"),
  open_post_editor: rule([R, A], "none", "ok"),
  open_video_editor: rule([R, A, W], "none", "ok"),
  prepare_post_video_depth: rule([R], "none", "forbidden"),
  prepare_post_video_upload: rule([W], "none", "not_found"),
  start_post_editor_session: rule([R, A, W], "none", "ok"),
  read_post_editor_session: rule([R], "none", "not_found"),
  update_post_editor_session: rule([W], "none", "validation_error"),
  propose_post_edit: rule([R, W], "none", "validation_error"),
  commit_post_editor_session: rule([R, W, V], "none", "not_found"),
  validate_post_editor_session: rule([R, V], "none", "not_found"),
  read_post_editor_options: rule([R], "none", "ok"),
  read_simplepost_settings: rule([R], "none", "ok"),
  update_simplepost_settings: rule([W], "none", "ok"),
  // Feed
  get_feed_status: rule([R], "personal", "ok"),
  add_feed_post: rule([W], "personal", "ok"),
  // Scheduling (BIGBANG)
  get_posting_slots: rule([R], "workspace", "ok"),
  update_posting_slots: rule([W], "workspace", "ok"),
  get_next_posting_slots: rule([R], "workspace", "ok"),
  list_post_categories: rule([R], "workspace", "ok"),
  create_post_category: rule([W], "workspace", "ok"),
  update_post_category: rule([W], "workspace", "not_found"),
  delete_post_category: rule([W], "workspace", "not_found"),
  // Inbox: the scope check never receives the workspace ID.
  list_inbox_items: rule([R], "personal", "ok"),
  refresh_inbox: rule([W], "personal", "ok"),
  reply_to_inbox_item: rule([W], "personal", "not_found"),
  like_inbox_item: rule([W], "personal", "not_found"),
  // Posts and accounts
  list_accounts: rule([A], "personal", "ok"),
  get_tiktok_creator_info: rule([A], "personal", "not_found"),
  upload_media: rule([W], "personal", "validation_error"),
  validate_post: rule([V], "personal", "ok"),
  preview_post: rule([V], "personal", "ok"),
  show_post_preview: rule([A, R], "personal", "ok"),
  reply_to_post: rule([W], "personal", "validation_error"),
  record_threads_schedule: rule([W], "personal", "ok"),
  create_post: rule([W], "personal", "ok"),
  inspect_posts: rule([R], "personal", "ok"),
  get_schedule: rule([R], "workspace", "ok"),
  show_schedule: rule([R], "workspace", "ok"),
  update_scheduled_post: rule([W], "personal", "not_found"),
  discard_scheduled_post: rule([W], "personal", "not_found"),
  // Post analytics
  refresh_analytics: rule([W], "personal", "ok"),
  get_analytics_summary: rule([R], "workspace", "ok"),
  list_post_analytics: rule([R], "workspace", "ok"),
  get_post_analytics: rule([R], "workspace", "ok"),
  get_account_analytics: rule([A], "workspace", "ok"),
  // Photo video: listed for VIDEO_EDITOR, or app-only for PLUGIN_EXTENSIONS, which the handler refuses.
  create_photo_video: rule([], "none", video("validation_error")),
  get_photo_video: rule([], "none", video("not_found")),
  show_photo_video_editor: rule([], "none", video("ok")),
  prepare_photo_video_depth: rule([], "none", video("not_found")),
  read_photo_video_asset: rule([], "none", video("not_found")),
  prepare_photo_video_upload: rule([], "none", video("validation_error")),
  get_photo_video_voiceover_access: rule([], "none", video("ok")),
  generate_photo_video_voiceover: rule([], "none", video("not_found")),
  update_photo_video: rule([], "none", video("not_found")),
  save_photo_video_editor: rule([], "none", video("not_found")),
  render_photo_video: rule([], "none", video("not_found")),
};

/** Tools that stay callable on a read-only connection (expired trial, team-only, video-only). */
const READABLE_WHEN_READ_ONLY = new Set([
  // SAVED_DATA_TOOLS in lib/mcp/registration.ts
  "list_accounts",
  "inspect_posts",
  "get_schedule",
  "show_schedule",
  "show_post_preview",
  "get_analytics_summary",
  "list_post_analytics",
  "get_post_analytics",
  "get_account_analytics",
  "get_posting_slots",
  "list_post_categories",
  "list_workspaces",
  "get_team_workspace",
  "get_workspace_connections",
  "read_workspace_file",
  "whats_new",
  "submit_feedback",
  // Workspace roles gate collaboration, not the member's own plan.
  "get_simplepost_team_workspace",
  "manage_workspaces",
  "manage_team_workspace",
  "update_workspace_post",
  "upload_workspace_file",
  // Photo video has its own access check.
  ...Object.keys(TOOL_RULES).filter((name) => name.includes("photo_video")),
]);

/**
 * CURRENT BEHAVIOR (decision pending): should these read-only-annotated tools stay available after a
 * trial ends or on a team-only connection? They are blocked as "trial ended" today.
 */
const READ_ONLY_HINT_BUT_BLOCKED = [
  "get_next_posting_slots",
  "read_simplepost_settings",
  "read_post_editor_options",
  "read_post_editor_session",
  "open_post_editor",
  "open_video_editor",
  "prepare_post_video_depth",
  "get_tiktok_creator_info",
];

/** Read tools whose own code expects read-only callers, but which an expired trial cannot call. See the KNOWN BUG tests. */
const EXPIRED_TRIAL_READ_BUGS = [
  "open_simplepost_workspace",
  "get_simplepost_workspace",
  "list_inbox_items",
  "get_feed_status",
];

const isReadOnly = (s: Scenario) => s.billing !== "trial";
const hasScope = (s: Scenario, scope: Scope) => s.scope.split(" ").includes(scope);

function expectedOutcome(s: Scenario, tool: string): Outcome {
  const toolRule = TOOL_RULES[tool];
  if (!toolRule) throw new Error(`No expectation for ${tool}`);
  if (isReadOnly(s) && !READABLE_WHEN_READ_ONLY.has(tool)) return "read_only_error";
  // Team-only connections must name a workspace; tools without a workspace ID ask for a plan before checking scopes.
  if (s.billing === "teamOnly" && toolRule.team === "personal") return "billing_error";
  if (!toolRule.scopes.every((scope) => hasScope(s, scope))) return "scope_error";
  return typeof toolRule.allowed === "function" ? toolRule.allowed(s) : toolRule.allowed;
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

type Fixture = { userId: string; token: string; accountId: string; draftId: string; workspaceId?: string };
const fixtures = new Map<string, Fixture>();
const listings = new Map<string, { tools?: ListedTool[]; status: number }>();
const userIdOf = (s: Scenario) => `am-m-${s.id}`;

beforeAll(async () => {
  blockNetwork();
  await removeUsers([OWNER, ...SCENARIOS.map((s) => userIdOf(s))]);
  await createUser(OWNER, { features: ["TEAM_WORKSPACES"], billing: "trial" });
  for (const s of SCENARIOS) {
    const userId = userIdOf(s);
    await createUser(userId, {
      features: s.features,
      billing: s.billing === "trial" || s.billing === "expired" ? s.billing : "none",
    });
    const accountId = `${userId}-x`;
    await connectAccount(userId, accountId, "x", { username: "matrix" });
    await seedDailySlot(userId);
    const draftId = `${userId}-draft`;
    await prisma.post.create({
      data: { id: draftId, userId, status: "draft", message: "Matrix draft", accounts: { connect: { id: accountId } } },
    });
    const workspaceId = s.billing === "teamOnly" ? await createTeamWorkspace(`${userId}-ws`, OWNER, userId) : undefined;
    const token = await mintMcpToken(userId, s.scope);
    fixtures.set(s.id, { userId, token, accountId, draftId, workspaceId });
    listings.set(s.id, await listToolsOrStatus(token));
  }
});

afterAll(async () => {
  await removeUsers([OWNER, ...SCENARIOS.map((s) => userIdOf(s))]);
  await prisma.$disconnect();
});

/** Minimal valid arguments. Writes target missing IDs or drafts, so nothing reaches a provider. */
function argsFor(tool: string, f: Fixture): Record<string, unknown> {
  const ws = f.workspaceId;
  const key = "am-matrix-key";
  const table: Record<string, Record<string, unknown>> = {
    list_workspaces: {},
    get_team_workspace: { workspaceId: ws ?? FAKE },
    get_simplepost_team_workspace: { workspaceId: ws ?? FAKE },
    get_workspace_connections: { workspaceId: ws ?? FAKE },
    read_workspace_file: { workspaceId: ws ?? FAKE, fileId: FAKE },
    manage_workspaces: { command: { action: "accept", workspaceId: FAKE, inviteId: FAKE } },
    manage_team_workspace: { workspaceId: FAKE, command: { action: "revoke", inviteId: FAKE } },
    update_workspace_post: { workspaceId: FAKE, command: { action: "comment", postId: FAKE, body: "Matrix" } },
    disconnect_workspace_account: { workspaceId: FAKE, accountId: FAKE },
    upload_workspace_file: { workspaceId: FAKE, url: "https://example.invalid/a.png" },
    whats_new: {},
    submit_feedback: { category: "other", message: "Access matrix fixture" },
    open_simplepost_workspace: {},
    get_simplepost_workspace: {},
    open_post_editor: {},
    open_video_editor: { postId: f.draftId },
    prepare_post_video_depth: { url: "https://example.invalid/a.png" },
    prepare_post_video_upload: { sessionId: UUID, size: 1 },
    start_post_editor_session: {},
    read_post_editor_session: { sessionId: UUID },
    update_post_editor_session: { sessionId: UUID, expectedRevision: 0, content: { message: "x", accountIds: [] } },
    propose_post_edit: { sessionId: UUID, expectedRevision: 0, patch: { message: "x" }, explanation: "x" },
    commit_post_editor_session: { sessionId: UUID, expectedRevision: 0, mode: "draft" },
    validate_post_editor_session: { sessionId: UUID, expectedRevision: 0 },
    read_post_editor_options: { operation: { kind: "schedule", timeZone: "UTC" } },
    read_simplepost_settings: {},
    update_simplepost_settings: { set: { calendarView: "week" } },
    get_feed_status: {},
    add_feed_post: { platform: "x", postId: "1", publishedAt: "2026-01-01T00:00:00Z", author: { username: "a" } },
    get_posting_slots: {},
    update_posting_slots: { slots: [{ time: "09:00", weekdays: [0, 1, 2, 3, 4, 5, 6] }] },
    get_next_posting_slots: { accountIds: [f.accountId] },
    list_post_categories: {},
    create_post_category: { name: "Matrix" },
    update_post_category: { categoryId: FAKE, name: "Renamed" },
    delete_post_category: { categoryId: FAKE },
    list_inbox_items: {},
    refresh_inbox: { platforms: ["bluesky"] },
    reply_to_inbox_item: { itemId: FAKE, body: "x", idempotencyKey: key },
    like_inbox_item: { itemId: FAKE },
    list_accounts: {},
    get_tiktok_creator_info: { accountId: FAKE },
    // Both sources: rejected after the scope check and before any download.
    upload_media: {
      url: "https://example.invalid/a.png",
      file: { download_url: "https://example.invalid/a.png", file_id: "f" },
    },
    validate_post: { message: "Matrix", accountIds: [f.accountId] },
    preview_post: { message: "Matrix", accountIds: [f.accountId] },
    show_post_preview: { postId: f.draftId },
    reply_to_post: { accountId: FAKE, parentPostId: "1", message: "x", idempotencyKey: key },
    record_threads_schedule: { handle: "matrix", message: "Matrix", scheduledFor: futureAt(3), idempotencyKey: key },
    create_post: { message: "Matrix", accountIds: [f.accountId], postingMode: "draft" },
    inspect_posts: {},
    get_schedule: {},
    show_schedule: {},
    update_scheduled_post: { postId: FAKE, message: "x" },
    discard_scheduled_post: { postId: FAKE },
    refresh_analytics: { platforms: ["bluesky"] },
    get_analytics_summary: { refresh: "none" },
    list_post_analytics: { refresh: "none" },
    get_post_analytics: { postIds: [f.draftId], refresh: "none" },
    get_account_analytics: { refresh: "none" },
    create_photo_video: { requestKey: key },
    get_photo_video: { videoId: UUID },
    show_photo_video_editor: {},
    prepare_photo_video_depth: { videoId: UUID, assetId: FAKE },
    read_photo_video_asset: { videoId: UUID, assetId: FAKE, offset: 0 },
    prepare_photo_video_upload: { videoId: UUID, type: "image/png", size: 1 },
    get_photo_video_voiceover_access: {},
    generate_photo_video_voiceover: { videoId: UUID, speech: { text: "x", voice: "marin" } },
    update_photo_video: { videoId: UUID, expectedRevision: 0, settings: { title: "x" } },
    save_photo_video_editor: { videoId: UUID, expectedRevision: 0, project: {} },
    render_photo_video: { videoId: UUID, expectedRevision: 0 },
  };
  if (!(tool in table)) throw new Error(`No minimal arguments for ${tool}`);
  return table[tool];
}

/** Team-only fixtures name their workspace on every tool that accepts one. */
function callArgs(tool: ListedTool, f: Fixture) {
  const args = argsFor(tool.name, f);
  return f.workspaceId && tool.inputSchema.properties && "workspaceId" in tool.inputSchema.properties
    ? { workspaceId: f.workspaceId, ...args }
    : args;
}

async function callAll(s: Scenario, names?: string[]) {
  const f = fixtures.get(s.id)!;
  const outcomes: Record<string, Outcome> = {};
  for (const tool of listings.get(s.id)!.tools ?? []) {
    if (PARTNER_TOOLS.has(tool.name) || (names && !names.includes(tool.name))) continue;
    outcomes[tool.name] = classify(await rawToolCall(f.token, tool.name, callArgs(tool, f)));
  }
  return outcomes;
}

const POST_TOOLS = ["create_post", "update_scheduled_post", "validate_post", "preview_post", "show_post_preview"];
const toolNames = (id: string) => (listings.get(id)!.tools ?? []).map((tool) => tool.name).sort();
const inputFields = (id: string, tool: string) =>
  Object.keys(listings.get(id)!.tools?.find((entry) => entry.name === tool)?.inputSchema.properties ?? {}).sort();

// ---------------------------------------------------------------------------
// Listing
// ---------------------------------------------------------------------------

describe("tools/list", () => {
  it.each(SCENARIOS.map((s) => s.id))("lists the expected tools and post fields for %s", (id) => {
    const listed = listings.get(id)!;
    expect({
      status: listed.status,
      tools: toolNames(id),
      postToolFields: Object.fromEntries(POST_TOOLS.map((tool) => [tool, inputFields(id, tool)])),
    }).toMatchSnapshot();
  });

  it("refuses a connection with no plan, team workspace or photo video access before listing", () => {
    expect(listings.get("noplan-all-full")!.status).toBe(402);
  });

  it("lists no Media tools for media scopes without the partner pilot", () => {
    expect(toolNames("trial-all-full-media")).toEqual(toolNames("trial-all-full"));
  });

  it("lists Media tools for the partner pilot only with media scopes", () => {
    expect(toolNames("pilot-all-full")).toEqual(
      expect.arrayContaining(["simple_photo_connection", "import_simple_photo"]),
    );
    expect(toolNames("pilot-all-full")).not.toContain("list_media");
    expect(toolNames("pilot-all-full-media")).toEqual(expect.arrayContaining(["list_media", "attach_library_media"]));
    expect(inputFields("pilot-all-full-media", "create_post")).toContain("libraryAssetIds");
    expect(inputFields("pilot-all-full", "create_post")).not.toContain("libraryAssetIds");
  });

  it("hides BIGBANG, UTM and image-fit fields from post tools without the flags", () => {
    const gated = ["accountSchedules", "categoryId", "firstComment", "imageFit", "timeZone", "utm"];
    expect(inputFields("trial-none-full", "create_post")).toEqual(expect.not.arrayContaining(gated));
    expect(inputFields("trial-all-full", "create_post")).toEqual(expect.arrayContaining(gated));
    expect(inputFields("trial-bigbang-full", "create_post")).toEqual(expect.arrayContaining(["firstComment", "utm"]));
    expect(inputFields("trial-bigbang-full", "create_post")).not.toContain("imageFit");
  });

  it("offers only photo video tools to a video-only connection", () => {
    expect(toolNames("videoonly-video-full").every((name) => name.includes("photo_video"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Calling
// ---------------------------------------------------------------------------

describe("tools/call", () => {
  const called = SCENARIOS.filter((s) => s.billing !== "none");

  it.each(called.map((s) => s.id))("gives each listed tool its expected outcome for %s", async (id) => {
    const s = scenario(id);
    const actual = await callAll(s);
    const expected = Object.fromEntries(Object.keys(actual).map((tool) => [tool, expectedOutcome(s, tool)]));
    if (id === "expired-all-full")
      for (const tool of EXPIRED_TRIAL_READ_BUGS) {
        delete actual[tool];
        delete expected[tool];
      }
    expect(actual).toEqual(expected);
  });

  it("blocks read-only-annotated tools outside the saved-data list after a trial ends", async () => {
    // CURRENT BEHAVIOR (decision pending): see READ_ONLY_HINT_BUT_BLOCKED.
    const outcomes = await callAll(scenario("expired-all-full"), READ_ONLY_HINT_BUT_BLOCKED);
    expect(Object.keys(outcomes).sort()).toEqual([...READ_ONLY_HINT_BUT_BLOCKED].sort());
    expect(new Set(Object.values(outcomes))).toEqual(new Set(["read_only_error"]));
  });

  it("reports a team-only connection's blocked writes as an ended trial", async () => {
    // CURRENT BEHAVIOR (decision pending): team-only members never had a trial; is "Your trial has ended" the right message?
    const f = fixtures.get("teamonly-all-full")!;
    const result = await rawToolCall(f.token, "update_posting_slots", {
      workspaceId: f.workspaceId,
      slots: [{ time: "09:00", weekdays: [1] }],
    });
    expect(classify(result)).toBe("read_only_error");
  });

  it("drops BIGBANG fields from unentitled callers instead of rejecting them", async () => {
    // CURRENT BEHAVIOR (decision pending): hidden fields are stripped silently; should they be rejected?
    const f = fixtures.get("trial-none-full")!;
    const result = await rawToolCall(f.token, "create_post", {
      message: "Matrix hidden fields",
      accountIds: [f.accountId],
      postingMode: "draft",
      firstComment: { enabled: true, text: "Hidden", delayMinutes: 0 },
      utm: { source: "matrix" },
    });
    expect(classify(result)).toBe("ok");
    const post = await prisma.post.findFirstOrThrow({ where: { userId: f.userId, message: "Matrix hidden fields" } });
    expect(post).toMatchObject({ firstCommentEnabled: false, firstCommentText: null });
  });

  // KNOWN BUG: the workspace payload branches on readOnly, but registration blocks it after a trial ends (lib/mcp/registration.ts:33)
  it.failing("lets an expired trial open the SimplePost workspace", async () => {
    const outcomes = await callAll(scenario("expired-all-full"), [
      "open_simplepost_workspace",
      "get_simplepost_workspace",
    ]);
    expect(outcomes).toEqual({ open_simplepost_workspace: "ok", get_simplepost_workspace: "ok" });
  });

  // KNOWN BUG: list_inbox_items computes canManage for readOnly callers, but registration blocks it (lib/mcp/registration.ts:33)
  it.failing("lets an expired trial list Inbox items", async () => {
    expect(await callAll(scenario("expired-all-full"), ["list_inbox_items"])).toEqual({ list_inbox_items: "ok" });
  });

  // KNOWN BUG: the Feed registers only get_feed_status for readOnly callers, then registration blocks it (lib/mcp/registration.ts:33)
  it.failing("lets an expired trial read the Feed status", async () => {
    expect(await callAll(scenario("expired-all-full"), ["get_feed_status"])).toEqual({ get_feed_status: "ok" });
  });
});

// ---------------------------------------------------------------------------
// REST comparison
// ---------------------------------------------------------------------------

type Endpoint = {
  name: string;
  tool: string;
  method: string;
  url: (f: Fixture) => string;
  body?: (f: Fixture) => unknown;
  args: (f: Fixture) => Record<string, unknown>;
};
const wsQuery = (f: Fixture, sep = "?") => (f.workspaceId ? `${sep}workspace=${f.workspaceId}` : "");
const ENDPOINTS: Endpoint[] = [
  { name: "list posts", tool: "inspect_posts", method: "GET", url: () => "/api/v1/posts", args: () => ({}) },
  {
    name: "create draft",
    tool: "create_post",
    method: "POST",
    url: () => "/api/v1/posts",
    body: (f) => ({ message: "Matrix REST", accountIds: [f.accountId], postingMode: "draft" }),
    args: (f) => ({ message: "Matrix REST", accountIds: [f.accountId], postingMode: "draft" }),
  },
  {
    name: "list categories",
    tool: "list_post_categories",
    method: "GET",
    url: (f) => `/api/v1/categories${wsQuery(f)}`,
    args: (f) => ({ workspaceId: f.workspaceId }),
  },
  {
    name: "update posting slots",
    tool: "update_posting_slots",
    method: "PUT",
    url: (f) => `/api/v1/posting-slots${wsQuery(f)}`,
    body: () => ({ slots: [{ time: "09:00", weekdays: [0, 1, 2, 3, 4, 5, 6] }] }),
    args: (f) => ({ workspaceId: f.workspaceId, slots: [{ time: "09:00", weekdays: [0, 1, 2, 3, 4, 5, 6] }] }),
  },
  {
    name: "next posting slots",
    tool: "get_next_posting_slots",
    method: "GET",
    url: (f) => `/api/v1/posting-slots/next?accountIds=${f.accountId}${wsQuery(f, "&")}`,
    args: (f) => ({ workspaceId: f.workspaceId, accountIds: [f.accountId] }),
  },
  {
    name: "list inbox",
    tool: "list_inbox_items",
    method: "GET",
    url: (f) => `/api/v1/social/inbox${wsQuery(f)}`,
    args: (f) => ({ workspaceId: f.workspaceId }),
  },
  {
    name: "analytics summary",
    tool: "get_analytics_summary",
    method: "GET",
    url: (f) => `/api/v1/analytics/summary?refresh=none${wsQuery(f, "&")}`,
    args: (f) => ({ workspaceId: f.workspaceId, refresh: "none" }),
  },
];

/** `not_listed` means the tool is absent from tools/list. */
type McpOutcome = Outcome | "not_listed";
type RestRow = {
  scenario: string;
  endpoint: string;
  mcp: McpOutcome;
  browser: Outcome;
  bearer: Outcome;
  /** Explains an allow/deny disagreement between MCP and either REST session. */
  note?: string;
  /** The row states the correct behaviour and fails today. */
  knownBug?: string;
};

const NO_FLAG_SLOTS =
  "CURRENT BEHAVIOR (decision pending): REST keeps Personal posting slots without BIGBANG; MCP offers them only with BIGBANG";
const EXPIRED_BEARER =
  "CURRENT BEHAVIOR (decision pending): REST allows expired-trial reads only for browser sessions (lib/middleware/auth.ts:181); MCP allows them for the same token";
const TEAM_ONLY_MCP =
  "CURRENT BEHAVIOR (decision pending): team-only access to a member's workspace exists only on MCP; REST asks for a plan";

const ROWS: RestRow[] = [
  ...(
    [
      ["list posts", "ok", "ok", "ok"],
      ["create draft", "ok", "ok", "ok"],
      ["list categories", "ok", "ok", "ok"],
      ["update posting slots", "ok", "ok", "ok"],
      ["next posting slots", "ok", "ok", "ok"],
      ["list inbox", "ok", "ok", "ok"],
      ["analytics summary", "ok", "ok", "ok"],
    ] as const
  ).map(
    ([endpoint, mcp, browser, bearer]): RestRow => ({ scenario: "trial-all-full", endpoint, mcp, browser, bearer }),
  ),
  ...(
    [
      ["list posts", "ok", "ok", "ok"],
      ["create draft", "ok", "ok", "ok"],
      ["list categories", "not_listed", "feature_error", "feature_error"],
      ["update posting slots", "not_listed", "ok", "ok", NO_FLAG_SLOTS],
      ["next posting slots", "not_listed", "feature_error", "feature_error"],
      ["list inbox", "not_listed", "feature_error", "feature_error"],
      ["analytics summary", "not_listed", "feature_error", "feature_error"],
    ] as const
  ).map(
    ([endpoint, mcp, browser, bearer, note]): RestRow => ({
      scenario: "trial-none-full",
      endpoint,
      mcp,
      browser,
      bearer,
      note,
    }),
  ),
  ...(
    [
      ["list posts", "ok", "ok", "ok"],
      ["create draft", "scope_error", "ok", "scope_error"],
      ["list categories", "ok", "ok", "ok"],
      ["update posting slots", "scope_error", "ok", "scope_error"],
      ["next posting slots", "ok", "ok", "ok"],
      ["list inbox", "ok", "ok", "ok"],
      ["analytics summary", "ok", "ok", "ok"],
    ] as const
  ).map(
    ([endpoint, mcp, browser, bearer]): RestRow => ({
      scenario: "trial-all-read",
      endpoint,
      mcp,
      browser,
      bearer,
      // The browser session is the user, not the narrowed grant.
      ...(mcp === "scope_error" && {
        note: "Browser sessions are not limited by OAuth scopes",
        // KNOWN BUG: a posts:read token without enforceRestScopes writes over REST (lib/middleware/auth.ts:79, lib/mcp/rest-scopes.ts:46)
        knownBug: "posts:read bearer token can write over REST",
      }),
    }),
  ),
  ...(
    [
      ["list posts", "ok", "ok", "billing_error", EXPIRED_BEARER],
      ["create draft", "read_only_error", "billing_error", "billing_error"],
      ["list categories", "ok", "ok", "billing_error", EXPIRED_BEARER],
      ["update posting slots", "read_only_error", "billing_error", "billing_error"],
      [
        "next posting slots",
        "read_only_error",
        "ok",
        "billing_error",
        "CURRENT BEHAVIOR (decision pending): the browser may read next slots after a trial ends; MCP blocks get_next_posting_slots",
      ],
      ["analytics summary", "ok", "ok", "billing_error", EXPIRED_BEARER],
    ] as const
  ).map(
    ([endpoint, mcp, browser, bearer, note]): RestRow => ({
      scenario: "expired-all-full",
      endpoint,
      mcp,
      browser,
      bearer,
      note,
    }),
  ),
  {
    scenario: "expired-all-full",
    endpoint: "list inbox",
    mcp: "ok",
    browser: "ok",
    bearer: "billing_error",
    note: EXPIRED_BEARER,
    // KNOWN BUG: the browser reads the Inbox after a trial ends, MCP blocks list_inbox_items (lib/mcp/registration.ts:33)
    knownBug: "expired trial cannot list Inbox items over MCP",
  },
  ...(
    [
      ["list posts", "billing_error", "billing_error", "billing_error"],
      ["create draft", "read_only_error", "billing_error", "billing_error"],
      ["list categories", "ok", "billing_error", "billing_error", TEAM_ONLY_MCP],
      ["update posting slots", "read_only_error", "billing_error", "billing_error"],
      ["next posting slots", "read_only_error", "billing_error", "billing_error"],
      ["list inbox", "read_only_error", "billing_error", "billing_error"],
      ["analytics summary", "ok", "billing_error", "billing_error", TEAM_ONLY_MCP],
    ] as const
  ).map(
    ([endpoint, mcp, browser, bearer, note]): RestRow => ({
      scenario: "teamonly-all-full",
      endpoint,
      mcp,
      browser,
      bearer,
      note,
    }),
  ),
  ...ENDPOINTS.map(
    (endpoint): RestRow => ({
      scenario: "videoonly-video-full",
      endpoint: endpoint.name,
      mcp: "not_listed",
      browser: "billing_error",
      bearer: "billing_error",
    }),
  ),
];

const allows = (outcome: McpOutcome) => outcome === "ok";

async function observe(row: RestRow) {
  const f = fixtures.get(row.scenario)!;
  const endpoint = ENDPOINTS.find((entry) => entry.name === row.endpoint)!;
  const listed = listings.get(row.scenario)!.tools?.some((tool) => tool.name === endpoint.tool);
  const mcp: McpOutcome = listed ? classify(await rawToolCall(f.token, endpoint.tool, endpoint.args(f))) : "not_listed";
  const body = endpoint.body?.(f);
  const browser = classifyRest(await web(f.userId).request(endpoint.method, endpoint.url(f), body));
  // A session header for an unrelated user proves the bearer token alone authorises the request.
  const bearer = classifyRest(
    await web("am-m-nobody").request(endpoint.method, endpoint.url(f), body, { authorization: `Bearer ${f.token}` }),
  );
  return { mcp, browser, bearer };
}

describe("REST parity", () => {
  const title = "%s: %s agrees with MCP or is explained";
  const cases = (rows: RestRow[]) => rows.map((row) => [row.scenario, row.endpoint, row] as const);

  it.each(cases(ROWS.filter((row) => !row.knownBug)))(title, async (_scenario, _endpoint, row) => {
    expect(await observe(row)).toEqual({ mcp: row.mcp, browser: row.browser, bearer: row.bearer });
    const disagrees = allows(row.mcp) !== allows(row.browser) || allows(row.mcp) !== allows(row.bearer);
    expect({ disagrees, explained: Boolean(row.note) }).toEqual({ disagrees, explained: disagrees });
  });

  // KNOWN BUG rows: see `knownBug` on each row in ROWS.
  it.failing.each(cases(ROWS.filter((row) => row.knownBug)))(title, async (_scenario, _endpoint, row) => {
    expect(await observe(row)).toEqual({ mcp: row.mcp, browser: row.browser, bearer: row.bearer });
  });

  it("applies OAuth scopes to REST writes once REST scope enforcement is on", async () => {
    const f = fixtures.get("trial-all-read")!;
    await prisma.mcpAccessToken.updateMany({ where: { userId: f.userId }, data: { enforceRestScopes: true } });
    try {
      const as = (method: string, url: string, body: unknown) =>
        web("am-m-nobody").request(method, url, body, { authorization: `Bearer ${f.token}` });
      const draft = { message: "Matrix REST", accountIds: [f.accountId], postingMode: "draft" };
      expect(classifyRest(await as("POST", "/api/v1/posts", draft))).toBe("scope_error");
      expect(classifyRest(await as("PUT", "/api/v1/posting-slots", { slots: [] }))).toBe("scope_error");
      expect(classifyRest(await as("GET", "/api/v1/posts", undefined))).toBe("ok");
    } finally {
      await prisma.mcpAccessToken.updateMany({ where: { userId: f.userId }, data: { enforceRestScopes: false } });
    }
  });
});
