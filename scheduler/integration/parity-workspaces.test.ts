/* eslint-disable unicorn/no-await-expression-member -- Parity assertions read fields from awaited client responses. */
jest.mock("@/lib/auth/auth", () => jest.requireActual("./support/mocks").authModule());
jest.mock("@/lib/oauth/credential-health", () => jest.requireActual("./support/mocks").credentialHealthModule());
jest.mock("@simple-post/sdk", () => jest.requireActual("./support/mocks").sdkModule());
jest.mock("next/server", () => jest.requireActual("./support/mocks").nextServerModule());
// No test sends invitations; keep every notification path offline anyway.
jest.mock("@/lib/resend/notification-email", () => ({ sendNotificationEmail: jest.fn() }));

import { deliveryStatus } from "@/components/workspaces/types";
import { createCategory } from "@/lib/categories/service";
import { prisma } from "@/lib/prisma";
import * as sdkValidation from "@/lib/validation/sdk-validation";
import { applyWorkspaceCommand } from "@/lib/workspaces/commands";
import { commandSchema, type Actor } from "@/lib/workspaces/contracts";

import {
  connectAccount,
  createUser,
  errorText,
  futureAt,
  mcp,
  mintMcpToken,
  removeUsers,
  web,
  type ToolResult,
} from "./support/harness";

type Role = "Admin" | "Editor" | "Viewer";
type Command = Record<string, unknown>;
type TeamPost = {
  id: string;
  revision: number;
  plannedAt: string | null;
  categoryId: string | null;
  stateId: string;
  deliveredAt: string | null;
  currentReviewId: string | null;
  variants: { accountId: string | null; platform: string }[];
  reviews: { id: string; outcome: string | null; decidedBy: string | null; deliveries: { status: string }[] }[];
  events: { kind: string; actorId: string; actorName: string; body: string }[];
};
type Workspace = { states: { id: string; kind: string; name: string }[]; posts: TeamPost[] };
type Entry = { postId: string | null; kind: string; status: string; workflowState?: string; at: string };
type Schedule = { days: { entries: Entry[] }[]; workspacePermissions?: Record<string, boolean> };

const ids = {
  owner: "pw-owner",
  editor: "pw-editor",
  approver: "pw-approver",
  outsider: "pw-outsider",
  teamOnly: "pw-team-only",
};
const roles = [
  ["Admin", true],
  ["Admin", false],
  ["Editor", true],
  ["Editor", false],
  ["Viewer", true],
  ["Viewer", false],
] as const satisfies readonly (readonly [Role, boolean])[];
const roleUser = (role: Role, approver: boolean) => `pw-role-${role.toLowerCase()}-${approver ? "approver" : "plain"}`;
const allUsers = [...Object.values(ids), ...roles.map(([role, approver]) => roleUser(role, approver))];
const TEAM = ["TEAM_WORKSPACES", "BIGBANG", "SOCIAL_INBOX"] as const;
const tokens: Record<string, string> = {};
const owner: Actor = { id: ids.owner, name: ids.owner, email: `${ids.owner}@example.invalid`, emailVerified: true };
let wid: string;
let accountId: string;
let categoryId: string;

/** Released deliveries reference team reviews without a cascade, so remove them before the workspace. */
async function cleanUp() {
  await prisma.post.deleteMany({ where: { userId: { in: allUsers } } });
  await removeUsers(allUsers);
}

beforeAll(async () => {
  await cleanUp();
  for (const id of allUsers.filter((id) => id !== ids.teamOnly)) await createUser(id, { features: [...TEAM] });
  // A team-only member: workspace access, but no trial or subscription of their own.
  await createUser(ids.teamOnly, { features: [...TEAM], billing: "none" });
  await prisma.complimentaryAccess.create({
    data: { userId: ids.owner, planKey: "advanced", expiresAt: new Date(Date.now() + 365 * 86_400_000) },
  });
  wid = (await web(ids.owner).post<{ id: string }>("/api/v1/workspaces", { name: "PW", icon: "P", description: "" }))
    .id;
  await prisma.teamMember.createMany({
    data: [
      { workspaceId: wid, userId: ids.editor, role: "Editor", approver: false },
      { workspaceId: wid, userId: ids.approver, role: "Viewer", approver: true },
      { workspaceId: wid, userId: ids.teamOnly, role: "Admin", approver: false },
      ...roles.map(([role, approver]) => ({ workspaceId: wid, userId: roleUser(role, approver), role, approver })),
    ],
  });
  accountId = (await connectAccount(ids.owner, "pw-linkedin", "linkedin", { workspaceId: wid, username: "pw-brand" }))
    .id;
  categoryId = (await createCategory(ids.owner, wid, { name: "PW launch" })).id;
  for (const id of allUsers) tokens[id] = await mintMcpToken(id);
});
afterAll(async () => {
  await cleanUp();
  await prisma.$disconnect();
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function draft(plannedAt: string | null, caption: string, withAccount = true): Command {
  return {
    plannedAt,
    ownerId: null,
    dueAt: null,
    variants: [{ platform: "linkedin", accountId: withAccount ? accountId : null, caption, fileIds: [], options: {} }],
  };
}

/** Prepares fixtures through the shared service as the workspace owner. */
async function ownerSend(command: Command) {
  return applyWorkspaceCommand(owner, wid, commandSchema.parse(command));
}

async function preparePost(plannedAt: string | null = null) {
  const { id } = await ownerSend({ action: "createPost", ...draft(plannedAt, "Fixture") });
  return id!;
}

async function currentReviewId(postId: string) {
  return (await prisma.teamPost.findUniqueOrThrow({ where: { id: postId } })).currentReviewId!;
}

const drivers = {
  web: (userId: string, command: Command) =>
    web(userId).post<{ id: string | null }>(`/api/v1/workspaces/${wid}`, command),
  mcp: async (userId: string, command: Command) => {
    const receipt = await mcp(tokens[userId]).call<{ postId: string | null }>("update_workspace_post", {
      workspaceId: wid,
      command,
    });
    return { id: receipt.postId };
  },
};

/** The fields both clients show for one team post. */
function project(workspace: Workspace, postId: string) {
  const post = workspace.posts.find((item) => item.id === postId);
  if (!post) return null;
  const state = workspace.states.find((item) => item.id === post.stateId)!;
  return {
    // The web labels the approved state "Approved" and otherwise shows the state name.
    state: state.kind === "approved" ? "Approved" : state.name,
    delivery: deliveryStatus(post as never),
    revision: post.revision,
    plannedAt: post.plannedAt,
    categoryId: post.categoryId ?? null,
    reviewId: post.currentReviewId,
    outcomes: post.reviews.map((review) => review.outcome),
  };
}

async function scheduleEntry(userId: string, postId: string, plannedAt: string) {
  const schedule = await mcp(tokens[userId]).call<Schedule>("get_schedule", {
    workspaceId: wid,
    view: "day",
    date: plannedAt.slice(0, 10),
    timeZone: "UTC",
  });
  return schedule.days.flatMap((day) => day.entries).find((entry) => entry.postId === postId) ?? "hidden";
}

/** Reads one post through the web workspace route, MCP get_team_workspace and MCP get_schedule. */
async function views(userId: string, postId: string) {
  const webView = project(await web(userId).get<Workspace>(`/api/v1/workspaces/${wid}`), postId);
  const read = await mcp(tokens[userId]).raw("get_team_workspace", { workspaceId: wid, postId });
  if (read.isError) expect(errorText(read)).toContain("Post not found");
  const mcpView = read.isError ? null : project(read.structuredContent as Workspace, postId);
  const plannedAt = webView?.plannedAt ?? mcpView?.plannedAt;
  return {
    web: webView,
    mcp: mcpView,
    calendar: plannedAt ? await scheduleEntry(userId, postId, plannedAt) : undefined,
  };
}

/** Both workspace reads agree, and the MCP calendar agrees with the web's delivery status. */
async function expectAgreement(userId: string, postId: string, expected: Record<string, unknown> | null) {
  const seen = await views(userId, postId);
  expect(seen.mcp).toEqual(seen.web);
  if (expected === null) {
    expect(seen.web).toBeNull();
    return seen;
  }
  expect(seen.web).toMatchObject(expected);
  if (!seen.web?.plannedAt) return seen;
  // The web calendar and post lists also skip canceled deliveries (components/workspaces/calendar.tsx:33).
  if (seen.web.delivery === "canceled") expect(seen.calendar).toBe("hidden");
  else
    expect(seen.calendar).toMatchObject({
      status: seen.web.delivery,
      workflowState: seen.web.state,
      at: seen.web.plannedAt,
    });
  return seen;
}

function deliveryOf(postId: string) {
  return prisma.post.findFirst({ where: { workspaceReview: { postId } } });
}

// ---------------------------------------------------------------------------
// 1 + 2. Lifecycle: write on one client, read on both
// ---------------------------------------------------------------------------

describe.each(["web", "mcp"] as const)("team post lifecycle driven through %s", (driver) => {
  const send = (userId: string, command: Command) => drivers[driver](userId, command);

  it("agrees on state, revision, planned time and category through review, approval and deletion", async () => {
    const plannedAt = futureAt(3, 10);
    const { id } = await send(ids.editor, { action: "createPost", ...draft(plannedAt, "First take"), categoryId });
    const postId = id!;
    await expectAgreement(ids.editor, postId, {
      state: "Draft",
      delivery: "draft",
      revision: 1,
      plannedAt,
      categoryId,
    });

    await send(ids.editor, { action: "submit", postId, revision: 1 });
    await expectAgreement(ids.editor, postId, { state: "In review", delivery: "draft", revision: 2 });

    await send(ids.approver, {
      action: "decide",
      postId,
      reviewId: await currentReviewId(postId),
      outcome: "changes",
      body: "Tighten the hook",
    });
    await expectAgreement(ids.editor, postId, { state: "Draft", revision: 3, outcomes: ["changes"] });

    await send(ids.editor, { action: "submit", postId, revision: 3 });
    await expectAgreement(ids.editor, postId, { state: "In review", revision: 4 });

    // A Viewer with approver access may edit; the edit supersedes the pending review.
    await send(ids.approver, {
      action: "edit",
      postId,
      revision: 4,
      ...draft(plannedAt, "Approver rewrite"),
      categoryId,
    });
    await expectAgreement(ids.editor, postId, { state: "Draft", revision: 5, reviewId: null, categoryId });

    await send(ids.editor, { action: "submit", postId, revision: 5 });
    await send(ids.approver, {
      action: "decide",
      postId,
      reviewId: await currentReviewId(postId),
      outcome: "approved",
      body: "",
    });
    // Approving a timed post schedules it.
    await expectAgreement(ids.editor, postId, {
      state: "Approved",
      delivery: "scheduled",
      revision: 8,
      plannedAt,
      categoryId,
    });
    expect(await deliveryOf(postId)).toMatchObject({ status: "scheduled", scheduledFor: new Date(plannedAt) });

    await send(ids.editor, { action: "deletePost", postId, revision: 8 });
    await expectAgreement(ids.editor, postId, null);
    expect(await deliveryOf(postId)).toBeNull();
  });

  it("agrees on an untimed approval and its release", async () => {
    const { id } = await send(ids.editor, { action: "createPost", ...draft(null, "Evergreen") });
    const postId = id!;
    await send(ids.approver, { action: "approve", postId, revision: 1 });
    // Untimed posts are on neither calendar.
    const approved = await expectAgreement(ids.editor, postId, {
      state: "Approved",
      delivery: "draft",
      plannedAt: null,
    });
    expect(approved.calendar).toBeUndefined();

    const plannedAt = futureAt(4, 11);
    await send(ids.editor, { action: "release", postId, reviewId: approved.web!.reviewId, plannedAt });
    await expectAgreement(ids.editor, postId, { state: "Approved", delivery: "scheduled", plannedAt });

    const { revision } = await prisma.teamPost.findUniqueOrThrow({ where: { id: postId } });
    await send(ids.editor, { action: "deletePost", postId, revision });
    await expectAgreement(ids.editor, postId, null);
  });
});

describe("delivered team posts", () => {
  async function scheduledPost(day: number) {
    const postId = await preparePost(futureAt(day, 12));
    await ownerSend({ action: "approve", postId, revision: 1 });
    const delivery = await deliveryOf(postId);
    expect(delivery).toMatchObject({ status: "scheduled" });
    return { postId, deliveryId: delivery!.id };
  }

  it.each(["published", "failed"] as const)("report a %s delivery identically on both clients", async (status) => {
    const { postId, deliveryId } = await scheduledPost(5);
    // Simulate the dispatcher's outcome; nothing is sent to a network.
    await prisma.post.update({ where: { id: deliveryId }, data: { status } });
    await expectAgreement(ids.editor, postId, { state: "Approved", delivery: status });
  });

  // CURRENT BEHAVIOR (decision pending): should MCP show "pending" while the web shows "scheduled"?
  it("labels a delivery being published as pending on MCP and scheduled on the web", async () => {
    const { postId, deliveryId } = await scheduledPost(5);
    await prisma.post.update({ where: { id: deliveryId }, data: { status: "pending" } });
    const seen = await views(ids.editor, postId);
    expect(seen.mcp).toEqual(seen.web);
    expect(seen.web).toMatchObject({ delivery: "scheduled" });
    expect(seen.calendar).toMatchObject({ status: "pending", workflowState: "Approved" });
  });

  it("keeps a canceled delivery in both workspace reads and off both calendars", async () => {
    const { postId, deliveryId } = await scheduledPost(5);
    // A removed delivery row leaves the team post delivered with no deliveries.
    await prisma.post.delete({ where: { id: deliveryId } });
    const seen = await expectAgreement(ids.editor, postId, { state: "Approved", delivery: "canceled" });
    expect(seen.calendar).toBe("hidden");
  });
});

// ---------------------------------------------------------------------------
// 3. Role matrix
// ---------------------------------------------------------------------------

const commands = [
  "createPost",
  "edit",
  "comment",
  "submit",
  "approve",
  "decide",
  "move",
  "release",
  "deletePost",
  "settings",
] as const;
type CommandName = (typeof commands)[number];

/** Builds a fresh command with its preconditions, so each attempt starts from the same state. */
const prepare: Record<CommandName, () => Promise<Command>> = {
  createPost: async () => ({ action: "createPost", ...draft(null, "Matrix") }),
  edit: async () => ({ action: "edit", postId: await preparePost(), revision: 1, ...draft(null, "Edited") }),
  comment: async () => ({ action: "comment", postId: await preparePost(), body: "Looks good" }),
  submit: async () => ({ action: "submit", postId: await preparePost(), revision: 1 }),
  approve: async () => ({ action: "approve", postId: await preparePost(), revision: 1 }),
  decide: async () => {
    const postId = await preparePost();
    await ownerSend({ action: "submit", postId, revision: 1 });
    return { action: "decide", postId, reviewId: await currentReviewId(postId), outcome: "changes", body: "Not yet" };
  },
  move: async () => {
    const postId = await preparePost();
    await ownerSend({ action: "submit", postId, revision: 1 });
    const state = await prisma.teamState.findFirstOrThrow({ where: { workspaceId: wid, kind: "draft" } });
    return { action: "move", postId, revision: 2, stateId: state.id };
  },
  release: async () => {
    const postId = await preparePost();
    await ownerSend({ action: "approve", postId, revision: 1 });
    return { action: "release", postId, reviewId: await currentReviewId(postId), plannedAt: futureAt(6, 13) };
  },
  deletePost: async () => ({ action: "deletePost", postId: await preparePost(), revision: 1 }),
  settings: async () => ({ action: "settings", name: "PW", icon: "P", description: "" }),
};

/** Permissions as documented by lib/workspaces/access.ts authorize(). */
function expectedPermissions(role: Role, approver: boolean): Record<CommandName, boolean> {
  const member = role !== "Viewer";
  return {
    createPost: member,
    edit: member || approver,
    comment: member || approver,
    submit: member,
    approve: approver,
    decide: approver,
    move: member || approver,
    release: member || approver,
    deletePost: member,
    settings: role === "Admin",
  };
}

const DENIED = "Your workspace permissions do not allow this action";

async function attempt(client: "web" | "mcp", userId: string, command: Command) {
  if (client === "web") {
    const response = await web(userId).request<{ error?: string }>("POST", `/api/v1/workspaces/${wid}`, command);
    if (response.status < 300) return "allowed";
    return response.status === 403 && JSON.stringify(response.body).includes(DENIED)
      ? "denied"
      : `${response.status} ${JSON.stringify(response.body)}`;
  }
  const tool = command.action === "settings" ? "manage_team_workspace" : "update_workspace_post";
  const result: ToolResult = await mcp(tokens[userId]).raw(tool, { workspaceId: wid, command });
  if (!result.isError) return "allowed";
  return errorText(result).includes(DENIED) ? "denied" : errorText(result);
}

describe("role matrix", () => {
  it.each(roles)(
    "gives a %s (approver: %s) the same decision on web and MCP for every command",
    async (role, approver) => {
      const userId = roleUser(role, approver);
      const expected = expectedPermissions(role, approver);
      const outcomes: Record<string, { web: string; mcp: string }> = {};
      const wanted: Record<string, { web: string; mcp: string }> = {};
      for (const name of commands) {
        outcomes[name] = {
          web: await attempt("web", userId, await prepare[name]()),
          mcp: await attempt("mcp", userId, await prepare[name]()),
        };
        const outcome = expected[name] ? "allowed" : "denied";
        wanted[name] = { web: outcome, mcp: outcome };
      }
      expect(outcomes).toEqual(wanted);
    },
  );
});

// ---------------------------------------------------------------------------
// 4. Team-only member (no trial or subscription of their own)
// ---------------------------------------------------------------------------

describe("team-only member", () => {
  const user = ids.teamOnly;
  const slots = [{ time: "08:30", weekdays: [1, 3] }];

  it("reads the workspace and writes team posts on both clients", async () => {
    const client = mcp(tokens[user]);
    const listed = await client.call<{ workspaces: { id: string; role: string }[] }>("list_workspaces");
    expect(listed.workspaces).toContainEqual(expect.objectContaining({ id: wid, role: "Admin" }));

    const plannedAt = futureAt(7, 9);
    const viaMcp = await drivers.mcp(user, {
      action: "createPost",
      ...draft(plannedAt, "Team-only via MCP"),
      categoryId,
    });
    const viaWeb = await drivers.web(user, {
      action: "createPost",
      ...draft(plannedAt, "Team-only via web"),
      categoryId,
    });
    for (const postId of [viaMcp.id!, viaWeb.id!])
      await expectAgreement(user, postId, { state: "Draft", delivery: "draft", plannedAt, categoryId });

    const schedule = await client.call<Schedule>("get_schedule", { workspaceId: wid, view: "week" });
    expect(schedule.workspacePermissions).toMatchObject({ canEdit: true, canSchedule: false });
  });

  it("reads workspace slots and categories through MCP", async () => {
    const client = mcp(tokens[user]);
    await expect(client.call("get_posting_slots", { workspaceId: wid })).resolves.toMatchObject({ workspaceId: wid });
    const categories = await client.call<{ categories: { id: string }[] }>("list_post_categories", {
      workspaceId: wid,
    });
    expect(categories.categories).toContainEqual(expect.objectContaining({ id: categoryId }));
  });

  it("reads workspace slots and categories through the web", async () => {
    const session = web(user);
    expect((await session.request("GET", `/api/v1/posting-slots?workspace=${wid}`)).status).toBe(200);
    expect((await session.request("GET", `/api/v1/categories?workspace=${wid}`)).status).toBe(200);
  });

  it("lets a paying Admin member change workspace slots and categories on both clients", async () => {
    const admin = roleUser("Admin", false);
    await expect(mcp(tokens[admin]).call("update_posting_slots", { workspaceId: wid, slots })).resolves.toMatchObject({
      workspaceId: wid,
    });
    await expect(
      mcp(tokens[admin]).call("create_post_category", { workspaceId: wid, name: "PW admin via MCP" }),
    ).resolves.toMatchObject({ category: { name: "PW admin via MCP" } });
    await web(admin).put(`/api/v1/posting-slots?workspace=${wid}`, { slots });
    await web(admin).post(`/api/v1/categories?workspace=${wid}`, { name: "PW admin via web" });
  });

  it("changes workspace slots and categories through MCP", async () => {
    const client = mcp(tokens[user]);
    await expect(client.call("update_posting_slots", { workspaceId: wid, slots })).resolves.toMatchObject({
      workspaceId: wid,
    });
    await expect(
      client.call("create_post_category", { workspaceId: wid, name: "PW team-only MCP" }),
    ).resolves.toMatchObject({ category: { name: "PW team-only MCP" } });
  });

  it("changes workspace slots and categories through the web", async () => {
    const session = web(user);
    expect((await session.request("PUT", `/api/v1/posting-slots?workspace=${wid}`, { slots })).status).toBe(200);
    expect(
      (await session.request("POST", `/api/v1/categories?workspace=${wid}`, { name: "PW team-only web" })).status,
    ).toBe(201);
  });

  it("finds the next workspace slot on both clients without a personal plan", async () => {
    const session = web(user);
    await session.put(`/api/v1/posting-slots?workspace=${wid}`, { slots });
    const result = await mcp(tokens[user]).call<{ accounts: { accountId: string; scheduledFor: string }[] }>(
      "get_next_posting_slots",
      { workspaceId: wid, accountIds: [accountId], timeZone: "UTC" },
    );
    const webResult = await session.get<{ accounts: { accountId: string; scheduledFor: string }[] }>(
      `/api/v1/posting-slots/next?workspace=${wid}&accountIds=${accountId}&timeZone=UTC`,
    );
    expect(result.accounts).toEqual([expect.objectContaining({ accountId, scheduledFor: expect.any(String) })]);
    // MCP also supplies a formatted localTime. Compare the actual destination and instant.
    expect(webResult.accounts).toMatchObject([{ accountId, scheduledFor: result.accounts[0].scheduledFor }]);
  });

  it("keeps personal scheduling behind billing and workspace changes behind the Admin role", async () => {
    const session = web(user);
    expect((await session.request("PUT", "/api/v1/posting-slots", { slots })).status).toBe(402);
    expect((await session.request("POST", "/api/v1/categories", { name: "Personal" })).status).toBe(402);
    expect((await web(ids.editor).request("PUT", `/api/v1/posting-slots?workspace=${wid}`, { slots })).status).toBe(
      403,
    );
    const { category } = await session.post<{ category: { id: string } }>(`/api/v1/categories?workspace=${wid}`, {
      name: "Team category",
    });
    const personal = await createCategory(user, null, { name: "Private" });
    const disguised = `/api/v1/categories/${personal.id}?workspace=${wid}`;
    expect((await session.request("DELETE", disguised)).status).toBe(402);
    const url = `/api/v1/categories/${category.id}`;
    expect((await web(ids.editor).request("PATCH", url, { name: "Denied" })).status).toBe(403);
    expect((await session.request("PATCH", url, { name: "Updated category" })).status).toBe(200);
    expect((await session.request("DELETE", url)).status).toBe(200);
  });

  // CURRENT BEHAVIOR (decision pending): should a team-only member read a workspace inbox? Both clients refuse today.
  it("is refused the workspace inbox on both clients", async () => {
    const result = await mcp(tokens[user]).raw("list_inbox_items", { workspaceId: wid });
    expect(result.isError).toBe(true);
    expect(errorText(result)).toMatch(/trial has ended/i);
    expect((await web(user).request("GET", `/api/v1/social/inbox?workspace=${wid}`)).status).toBe(402);
  });
});

// ---------------------------------------------------------------------------
// 5. Guest approval
// ---------------------------------------------------------------------------

describe("guest approval", () => {
  const guest = web("pw-anonymous-guest");
  const preview = (body: Command) => guest.request("POST", "/api/v1/public-preview", body);

  it("shows a guest's comment and approval through MCP and the web", async () => {
    const plannedAt = futureAt(8, 15);
    const postId = await preparePost(plannedAt);
    await ownerSend({ action: "submit", postId, revision: 1 });
    const shares = await web(ids.owner).post<{ id: string; token: string; permission: string }[]>(
      "/api/v1/post-shares",
      { postId, workspaceId: wid, recipient: { name: "Client", permission: "approve" } },
    );
    const share = shares.find((item) => item.permission === "approve")!;
    const opened = await preview({ token: share.token });
    expect(opened).toMatchObject({ status: 200, body: { revision: 2, approved: false } });

    // Guests request changes with a comment.
    expect((await preview({ token: share.token, action: { kind: "comment", body: "Swap the photo" } })).status).toBe(
      204,
    );
    const guestComment = {
      kind: "comment",
      actorId: `guest:${share.id}`,
      actorName: "Client (guest)",
      body: "Swap the photo",
    };
    const commented = await mcp(tokens[ids.editor]).call<Workspace>("get_team_workspace", { workspaceId: wid, postId });
    expect(commented.posts[0].events).toContainEqual(expect.objectContaining(guestComment));
    const webPost = (await web(ids.editor).get<Workspace>(`/api/v1/workspaces/${wid}`)).posts.find(
      (p) => p.id === postId,
    )!;
    expect(webPost.events).toContainEqual(expect.objectContaining(guestComment));

    expect((await preview({ token: share.token, action: { kind: "approve", revision: 2 } })).status).toBe(204);
    const seen = await expectAgreement(ids.editor, postId, { state: "Approved", outcomes: ["approved"], revision: 4 });
    const approved = await mcp(tokens[ids.editor]).call<Workspace>("get_team_workspace", { workspaceId: wid, postId });
    expect(approved.posts[0].reviews[0]).toMatchObject({ outcome: "approved", decidedBy: `guest:${share.id}` });
    expect(seen.calendar).toMatchObject({ workflowState: "Approved" });
  });

  it("schedules a guest-approved timed post, like a member approval does", async () => {
    const plannedAt = futureAt(8, 16);
    const postId = await preparePost(plannedAt);
    await ownerSend({ action: "submit", postId, revision: 1 });
    const [share] = await web(ids.owner).post<{ id: string; token: string }[]>("/api/v1/post-shares", {
      postId,
      workspaceId: wid,
      recipient: { name: "Client", permission: "approve" },
    });
    expect((await preview({ token: share.token, action: { kind: "approve", revision: 2 } })).status).toBe(204);
    const seen = await expectAgreement(ids.editor, postId, { state: "Approved", delivery: "scheduled" });
    expect(seen.calendar).toMatchObject({ workflowState: "Approved" });
    expect(await deliveryOf(postId)).toMatchObject({ status: "scheduled", scheduledFor: new Date(plannedAt) });
    expect(await prisma.teamEvent.findFirst({ where: { postId, kind: "scheduled" } })).toMatchObject({
      actorId: `guest:${share.id}`,
      actorName: "Client (guest)",
    });
    // Approving again must not create a second delivery.
    expect((await preview({ token: share.token, action: { kind: "approve", revision: 2 } })).status).toBe(409);
    expect(await prisma.post.count({ where: { workspaceReview: { postId } } })).toBe(1);
  });

  it("keeps a guest approval when the post cannot be scheduled", async () => {
    const postId = await preparePost(futureAt(9, 16));
    await ownerSend({ action: "submit", postId, revision: 1 });
    const [share] = await web(ids.owner).post<{ token: string }[]>("/api/v1/post-shares", {
      postId,
      workspaceId: wid,
      recipient: { name: "Client", permission: "approve" },
    });
    // The provider checks run only when the approved version is scheduled.
    const failing = jest.spyOn(sdkValidation, "validatePostForAccounts").mockRejectedValueOnce(new Error("offline"));
    expect((await preview({ token: share.token, action: { kind: "approve", revision: 2 } })).status).toBe(204);
    failing.mockRestore();
    await expectAgreement(ids.editor, postId, { state: "Approved", delivery: "draft" });
    expect(await deliveryOf(postId)).toBeNull();
    await ownerSend({ action: "release", postId, reviewId: await currentReviewId(postId) });
    expect(await deliveryOf(postId)).toMatchObject({ status: "scheduled" });
  });
});

// ---------------------------------------------------------------------------
// 6. Isolation
// ---------------------------------------------------------------------------

describe("isolation", () => {
  const isolatedSlot = { time: "06:45", weekdays: [0, 1, 2, 3, 4, 5, 6] };
  let postId: string;
  let deliveryId: string;
  let plannedAt: string;
  let isolatedCategory: string;

  beforeAll(async () => {
    await web(ids.owner).put(`/api/v1/posting-slots?workspace=${wid}`, { slots: [isolatedSlot] });
    isolatedCategory = (
      await web(ids.owner).post<{ category: { id: string } }>(`/api/v1/categories?workspace=${wid}`, {
        name: "PW isolated",
      })
    ).category.id;
    plannedAt = futureAt(2, 6, 45);
    const { id } = await ownerSend({
      action: "createPost",
      ...draft(plannedAt, "Team only"),
      categoryId: isolatedCategory,
    });
    postId = id!;
    await ownerSend({ action: "approve", postId, revision: 1 });
    deliveryId = (await deliveryOf(postId))!.id;
  });

  it.each([ids.owner, ids.outsider])(
    "keeps workspace posts, slots and categories out of %s's Personal reads",
    async (userId) => {
      const client = mcp(tokens[userId]);
      const personal = await client.call<Schedule>("get_schedule", {
        view: "day",
        date: plannedAt.slice(0, 10),
        timeZone: "UTC",
      });
      const personalJson = JSON.stringify(personal);
      for (const hidden of [postId, deliveryId, isolatedSlot.time]) expect(personalJson).not.toContain(hidden);
      const inspected = JSON.stringify(await client.call("inspect_posts", { status: "all" }));
      for (const hidden of [postId, deliveryId]) expect(inspected).not.toContain(hidden);
      expect(JSON.stringify(await client.call("get_posting_slots", {}))).not.toContain(isolatedSlot.time);
      expect(JSON.stringify(await client.call("list_post_categories", {}))).not.toContain(isolatedCategory);

      const session = web(userId);
      for (const type of ["scheduled", "all"])
        expect(JSON.stringify(await session.get(`/api/v1/posts?type=${type}`))).not.toContain(deliveryId);
      expect(JSON.stringify(await session.get("/api/v1/posting-slots"))).not.toContain(isolatedSlot.time);
      expect(JSON.stringify(await session.get("/api/v1/categories"))).not.toContain(isolatedCategory);
    },
  );

  it("refuses a non-member's workspace reads on both clients", async () => {
    const client = mcp(tokens[ids.outsider]);
    for (const [tool, args] of [
      ["get_team_workspace", { workspaceId: wid }],
      ["get_schedule", { workspaceId: wid }],
      ["get_posting_slots", { workspaceId: wid }],
      ["list_post_categories", { workspaceId: wid }],
    ] as const) {
      const result = await client.raw(tool, args);
      expect({ tool, isError: result.isError, text: errorText(result) }).toMatchObject({
        tool,
        isError: true,
        text: expect.stringContaining("Workspace not found"),
      });
    }
    const session = web(ids.outsider);
    for (const url of [
      `/api/v1/workspaces/${wid}`,
      `/api/v1/posting-slots?workspace=${wid}`,
      `/api/v1/categories?workspace=${wid}`,
    ])
      expect({ url, status: (await session.request("GET", url)).status }).toEqual({ url, status: 404 });
  });
});
