/* eslint-disable unicorn/no-await-expression-member -- Integration assertions inspect committed database values. */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { NextRequest } from "next/server";

import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import { uploadFromBuffer, deleteFromStorage, generateFileKey, PlatformSchema } from "@simple-post/sdk";
import sharp from "sharp";

import { GET as inspiration } from "@/app/api/dashboard/inspiration/route";
import { POST as previewRequest } from "@/app/api/v1/public-preview/route";
import { deliveryStatus, workspacePostStatus } from "@/components/workspaces/types";
import { PostsModel } from "@/lib/db";
import { DEFAULT_MCP_SCOPE } from "@/lib/mcp/config";
import { registerTools } from "@/lib/mcp/server";
import { getAccountAnalyticsTool, getPostAnalyticsTool } from "@/lib/mcp/tools/analytics";
import { getSchedule } from "@/lib/mcp/tools/schedule";
import { registerWorkspaceTools } from "@/lib/mcp/tools/workspaces";
import { upsertConnectedAccount } from "@/lib/oauth/upsert";
import * as authSession from "@/lib/post-analytics/http/request-session";
import { listPostAnalytics } from "@/lib/post-analytics/query";
import { ensureAnalyticsRowsForUser } from "@/lib/post-analytics/service";
import { readPreview, sharedFile } from "@/lib/post-shares/preview";
import { manageShares, respond } from "@/lib/post-shares/service";
import { postToAccounts } from "@/lib/posting";
import { continueRepeats } from "@/lib/posting/continue-repeats";
import { dispatchDueScheduledPosts } from "@/lib/posting/scheduled-dispatcher";
import { prisma } from "@/lib/prisma";
import { sendNotificationEmail } from "@/lib/resend/notification-email";
import { encryptConnectedAccountSecrets } from "@/lib/security/connected-account-secrets";
import { collectUnusedStorage } from "@/lib/utils/storage-lifecycle";
import { acceptInvite, createWorkspace, readWorkspace } from "@/lib/workspaces/access";
import { applyWorkspaceCommand } from "@/lib/workspaces/commands";
import { workspaceConnections } from "@/lib/workspaces/connections";
import { commandSchema, snapshotSchema, type Actor } from "@/lib/workspaces/contracts";
import { fileRange, readFile, saveFile } from "@/lib/workspaces/files";
import { deliverWorkspaceInvitation } from "@/lib/workspaces/invitations";
import { normalizeWorkspaceLogo } from "@/lib/workspaces/logo";
import { runCommand } from "@/lib/workspaces/posts";
import { release } from "@/lib/workspaces/release";
import { retryDelivery } from "@/lib/workspaces/retry-delivery";

jest.mock("@/lib/post-analytics/http/request-session", () => ({ analyticsRequestSession: jest.fn() }));

jest.mock("@modelcontextprotocol/ext-apps/server", () => ({
  registerAppResource: jest.fn(),
  registerAppTool: (
    server: { registerTool: (...args: unknown[]) => unknown },
    name: string,
    config: Record<string, unknown>,
    callback: (...args: unknown[]) => unknown,
  ) => server.registerTool(name, config, callback),
}));

jest.mock("@/lib/resend/notification-email", () => ({ sendNotificationEmail: jest.fn() }));

jest.mock("@/lib/posting", () => ({
  ...jest.requireActual("@/lib/posting"),
  postToAccounts: jest.fn(),
}));
jest.mock("@/lib/oauth/credential-health", () => ({
  ...jest.requireActual("@/lib/oauth/credential-health"),
  refreshExpiringConnectedAccounts: async () => ({ checked: 0, refreshed: 0, failed: 0, skipped: 0 }),
}));
jest.mock("@/lib/notifications/billing-notifications", () => ({
  ...jest.requireActual("@/lib/notifications/billing-notifications"),
  dispatchBillingNotifications: jest.fn(),
}));
jest.mock("@/lib/notifications/disconnect-notifications", () => ({
  ...jest.requireActual("@/lib/notifications/disconnect-notifications"),
  dispatchDisconnectNotifications: jest.fn(),
}));
jest.mock("@/lib/webhooks", () => ({ dispatchPostWebhooks: jest.fn() }));

jest.mock("@simple-post/sdk", () => ({
  ...jest.requireActual("@simple-post/sdk"),
  uploadFromBuffer: jest.fn(),
  deleteFromStorage: jest.fn(),
  hydrateRemoteMediaSizesForAccounts: jest.fn(async () => []),
  validatePostReadiness: jest.fn(async () => []),
}));

function actor(id: string): Actor {
  return { id: "team-test-" + id, name: id, email: id + "@teams.example.invalid", emailVerified: true };
}
const admin = actor("admin"),
  editor = actor("editor"),
  viewer = actor("viewer"),
  other = actor("other");
const people = [admin, editor, viewer, other];
const newTeam = { name: "Editorial", icon: "E", description: "" };
const fields = {
  title: "Launch",
  plannedAt: "2035-01-01T12:00:00.000Z",
  ownerId: null,
  dueAt: null,
  variants: [{ platform: "linkedin", accountId: null, caption: "Ready", fileIds: [], options: {} }],
};
let wid: string;
function send(who: Actor, cmd: unknown) {
  const parsed = commandSchema.parse(cmd);
  if (parsed.action === "release") return release(who, wid, parsed.postId, parsed.reviewId);
  if (parsed.action === "retry") return retryDelivery(who, wid, parsed.postId, parsed.reviewId);

  return runCommand(who, wid, parsed);
}
async function clean() {
  await prisma.post.deleteMany({ where: { userId: { in: people.map((p) => p.id) } } });
  await prisma.user.deleteMany({ where: { id: { in: people.map((p) => p.id) } } });
  await prisma.storageDeletion.deleteMany({ where: { userId: { in: people.map((p) => p.id) } } });
}
beforeEach(async () => {
  delete process.env.SELF_HOSTED;
  await clean();
  await prisma.user.createMany({ data: people });
  await prisma.userFeature.create({ data: { userId: admin.id, feature: "TEAM_WORKSPACES" } });
  await prisma.complimentaryAccess.create({
    data: { userId: admin.id, planKey: "advanced", expiresAt: new Date("2040-01-01") },
  });
});
afterAll(async () => {
  await clean();
  await prisma.$disconnect();
});
function connectWorkspaceAccount() {
  return prisma.connectedAccount.create({
    data: {
      userId: admin.id,
      workspaceId: wid,
      platform: "linkedin",
      platformAccountId: "launch-brand",
      accessToken: "fixture",
      displayName: "Launch brand",
    },
  });
}
async function setup(connected = false) {
  wid = (await createWorkspace(admin, newTeam)).id;
  for (const [user, role, approver] of [
    [editor, "Editor", false],
    [viewer, "Viewer", true],
  ] as const) {
    await send(admin, { action: "invite", email: user.email, role, approver });
    const inv = await prisma.teamInvite.findFirstOrThrow({ where: { workspaceId: wid, email: user.email } });
    expect(inv.inviterEmail).toBe(admin.email);
    await expect(acceptInvite(other, wid, inv.id)).rejects.toThrow();
    await expect(acceptInvite({ ...user, emailVerified: false }, wid, inv.id)).rejects.toThrow();
    await acceptInvite(user, wid, inv.id);
    await expect(acceptInvite(user, wid, inv.id)).rejects.toThrow();
  }
  const account = connected ? await connectWorkspaceAccount() : null;
  await send(editor, {
    action: "createPost",
    ...fields,
    variants: [{ ...fields.variants[0], accountId: account?.id ?? null }],
  });
  return prisma.teamPost.findFirstOrThrow({ where: { workspaceId: wid } });
}
it("keeps complete emoji at the workspace title limit without truncating captions", async () => {
  wid = (await createWorkspace(admin, newTeam)).id;
  const prefix = "a".repeat(79);
  const caption = prefix + "🚀 launch";
  await send(admin, { ...fields, action: "createPost", variants: [{ ...fields.variants[0], caption }] });
  const post = await prisma.teamPost.findFirstOrThrow({ where: { workspaceId: wid } });
  expect(post).toMatchObject({ title: prefix, variants: [{ caption }] });

  const title = "a".repeat(78) + "🚀";
  const edited = title + " launch";
  await send(admin, {
    ...fields,
    action: "edit",
    postId: post.id,
    revision: post.revision,
    variants: [{ ...fields.variants[0], caption: edited }],
  });
  await expect(prisma.teamPost.findUniqueOrThrow({ where: { id: post.id } })).resolves.toMatchObject({
    title,
    variants: [{ caption: edited }],
  });
});
it("allows only the pilot to create workspaces, independently of billing and invitations", async () => {
  await prisma.complimentaryAccess.delete({ where: { userId: admin.id } });
  const workspace = await createWorkspace(admin, newTeam);
  wid = workspace.id;
  await createWorkspace(admin, newTeam);
  await send(admin, { action: "invite", email: other.email, role: "Editor", approver: false });
  const access = await prisma.complimentaryAccess.create({
    data: { userId: other.id, planKey: "pro", expiresAt: new Date("2040-01-01") },
  });
  await expect(createWorkspace(other, newTeam)).rejects.toMatchObject({ statusCode: 404 });
  expect(await prisma.userFeature.count({ where: { userId: other.id } })).toBe(0);
  expect(await prisma.complimentaryAccess.findUnique({ where: { userId: other.id } })).toEqual(access);
  await prisma.userFeature.deleteMany({ where: { userId: admin.id, feature: "TEAM_WORKSPACES" } });
  await expect(createWorkspace(admin, newTeam)).rejects.toMatchObject({ statusCode: 404 });
});
it("enforces membership, private media, state constraints and Viewer plus Approver permissions", async () => {
  const post = await setup();
  const ws = await readWorkspace(viewer, wid);
  expect(ws.posts).toHaveLength(1);
  expect(ws.states.at(-1)?.kind).toBe("approved");
  await expect(readWorkspace(other, wid)).rejects.toThrow();
  await expect(send(other, { action: "comment", postId: post.id, body: "Hi" })).rejects.toThrow();
  await send(viewer, { action: "comment", postId: post.id, body: "Please check the date" });
  await prisma.teamMember.update({
    where: { workspaceId_userId: { workspaceId: wid, userId: viewer.id } },
    data: { approver: false },
  });
  await expect(send(viewer, { action: "edit", ...fields, postId: post.id, revision: 1 })).rejects.toThrow();
  await expect(send(editor, { action: "remove", userId: viewer.id })).rejects.toThrow();
  expect(() => send(admin, { action: "deleteState", stateId: ws.states.at(-1)!.id })).toThrow();
  expect(() => send(admin, { action: "workflow" })).toThrow();
  await expect(
    send(editor, { action: "move", postId: post.id, revision: 1, stateId: ws.states.at(-1)!.id }),
  ).rejects.toThrow();
  expect(() => send(admin, { action: "state", name: "Design ready", position: 20 })).toThrow();
  const file = await saveFile(editor, wid, "cover.png", Buffer.from("89504e470d0a1a0a", "hex"));
  await expect(readFile(viewer, wid, file.id)).resolves.toMatchObject({ id: file.id });
  await expect(readFile(other, wid, file.id)).rejects.toThrow();
  await expect(saveFile(viewer, wid, "another.png", Buffer.from("89504e470d0a1a0a", "hex"))).rejects.toThrow();
  const another = (
    await prisma.teamWorkspace.create({
      data: {
        ...newTeam,
        creatorId: other.id,
        members: { create: { userId: other.id, role: "Admin", approver: true } },
      },
    })
  ).id;
  await expect(runCommand(other, another, { action: "comment", postId: post.id, body: "outside" })).rejects.toThrow();
  await expect(readFile(other, another, file.id)).rejects.toThrow();
});
it("pins decisions to snapshots, handles retries and preserves resubmission history", async () => {
  const { id: postId } = await setup(true);
  const account = await prisma.connectedAccount.findFirstOrThrow({ where: { workspaceId: wid } });
  const get = () => prisma.teamPost.findUniqueOrThrow({ where: { id: postId } });
  const submit = async () => {
    const { revision } = await get();
    const cmd = { action: "submit", postId, revision };
    await Promise.all([send(editor, cmd), send(editor, cmd)]);
    return (await get()).currentReviewId!;
  };
  const edit = async (caption: string, ownerId: string | null = null) =>
    send(editor, {
      ...fields,
      variants: [{ ...fields.variants[0], caption, accountId: account.id }],
      action: "edit",
      postId,
      revision: (await get()).revision,
      ownerId,
    });
  const decide = (reviewId: string, outcome: string) =>
    send(viewer, { action: "decide", postId, reviewId, outcome, body: "Check framing" });
  const first = await submit();
  await expect(release(admin, wid, postId, first)).rejects.toThrow();
  await edit("Updated");
  await expect(decide(first, "approved")).rejects.toThrow();
  const second = await submit();
  await expect(
    send(editor, { action: "decide", postId, reviewId: second, outcome: "approved", body: "" }),
  ).rejects.toThrow();
  await Promise.all([decide(second, "changes"), decide(second, "changes")]);
  const afterChanges = await get();
  expect((await prisma.teamState.findUniqueOrThrow({ where: { id: afterChanges.stateId } })).kind).toBe("draft");
  const third = await submit();
  await send(admin, { action: "member", userId: viewer.id, role: "Viewer", approver: false });
  await expect(decide(third, "approved")).rejects.toThrow();
  await expect(send(viewer, { action: "comment", postId, body: "Read only" })).rejects.toThrow();
  await send(admin, { action: "member", userId: viewer.id, role: "Viewer", approver: true });
  await Promise.all([decide(third, "approved"), decide(third, "approved")]);
  await edit("Updated", editor.id);
  expect((await get()).currentReviewId).toBe(third);
  await edit("Final");
  await expect(release(admin, wid, postId, third)).rejects.toThrow();
  const last = await submit();
  await decide(last, "approved");
  await Promise.all([release(admin, wid, postId, last), release(admin, wid, postId, last)]);
  expect(await prisma.teamReview.count({ where: { postId } })).toBe(4);
  expect(await prisma.teamEvent.count({ where: { postId, kind: "scheduled" } })).toBe(1);
  expect(await prisma.post.count({ where: { workspaceReviewId: last } })).toBe(1);
  expect((await prisma.teamReview.findUniqueOrThrow({ where: { id: first } })).snapshot).toMatchObject({
    variants: [{ caption: "Ready" }],
  });
});
it("queues only an approved connected snapshot once, leaving personal editing and calendars intact", async () => {
  const { id: postId } = await setup();
  const account = await connectWorkspaceAccount();
  expect((await readWorkspace(editor, wid)).accounts).toEqual([
    {
      id: account.id,
      platform: "linkedin",
      platformAccountId: "launch-brand",
      displayName: "Launch brand",
      username: null,
      profilePicture: null,
      updatedAt: account.updatedAt,
    },
  ]);
  await send(editor, {
    action: "edit",
    postId,
    revision: 1,
    ...fields,
    variants: [{ ...fields.variants[0], accountId: account.id }],
  });
  await send(editor, { action: "submit", revision: 2, postId });
  const reviewId = (await prisma.teamPost.findUniqueOrThrow({ where: { id: postId } })).currentReviewId!;
  await send(viewer, { action: "decide", postId, reviewId, outcome: "approved", body: "" });
  await expect(release(other, wid, postId, reviewId)).rejects.toThrow();
  expect(await prisma.post.count({ where: { userId: admin.id } })).toBe(0);
  await Promise.all([release(admin, wid, postId, reviewId), release(admin, wid, postId, reviewId)]);
  const deliveries = await prisma.post.findMany({ where: { workspaceReviewId: reviewId } });
  expect(deliveries).toHaveLength(1);
  expect(deliveries[0]).toMatchObject({ message: "Ready", status: "scheduled" });
  const repo = new PostsModel(admin.id);
  await expect(
    repo.updatePost(
      deliveries[0].id,
      { message: "changed" },
      { updatedAt: deliveries[0].updatedAt, status: "scheduled" },
    ),
  ).rejects.toThrow();
  await expect(repo.updatePost(deliveries[0].id, { message: "Unversioned edit" })).rejects.toThrow();
  const personal = await repo.createPost(
    { message: "Personal", status: "scheduled", scheduledFor: new Date(fields.plannedAt), media: [], accountIds: [] },
    admin.id,
  );
  await expect(
    repo.updatePost(personal.id, { message: "Edited" }, { updatedAt: personal.updatedAt, status: "scheduled" }),
  ).resolves.toMatchObject({ message: "Edited" });
  expect(await repo.getPostsBetween(new Date("2035-01-01"), new Date("2035-01-02"))).toHaveLength(1);
  await expect(repo.getPostById(deliveries[0].id)).resolves.toBeNull();
});

it.each([true, false])(
  "dispatches an approved workspace delivery only when its account is connected: %s",
  async (connected) => {
    const { id: postId } = await setup(true);
    const account = await prisma.connectedAccount.findFirstOrThrow({ where: { workspaceId: wid } });
    await send(editor, { action: "submit", postId, revision: 1 });
    const { currentReviewId: reviewId } = await prisma.teamPost.findUniqueOrThrow({ where: { id: postId } });
    await send(viewer, { action: "decide", postId, reviewId, outcome: "approved", body: "" });
    await release(admin, wid, postId, reviewId!);
    const delivery = await prisma.post.findFirstOrThrow({ where: { workspaceReviewId: reviewId! } });
    await prisma.post.update({ where: { id: delivery.id }, data: { scheduledFor: new Date(0) } });
    if (!connected) await prisma.connectedAccount.delete({ where: { id: account.id } });
    jest.mocked(postToAccounts).mockImplementation(async (_userId, _message, _media, accountIds) =>
      accountIds.map((accountId) => ({
        accountId,
        platform: "linkedin",
        success: true,
        postId: "published-workspace-post",
      })),
    );

    const result = await dispatchDueScheduledPosts();
    const saved = await prisma.post.findUniqueOrThrow({ where: { id: delivery.id } });

    if (connected) {
      expect(result.postResults).toContainEqual({ postId: delivery.id, success: true, status: "published" });
      expect(saved).toMatchObject({
        status: "published",
        accountResults: { [account.id]: { success: true, postId: "published-workspace-post" } },
      });
    } else {
      const errorMessage = "One or more accounts for this scheduled post no longer exist.";
      expect(result.postResults).toContainEqual({
        postId: delivery.id,
        success: false,
        status: "failed",
        errorMessage,
      });
      expect(saved).toMatchObject({ status: "failed", publishedAt: null, accountResults: null, errorMessage });
      const workspace = await readWorkspace(viewer, wid, { postId, page: 1, limit: 1 });
      expect(workspace.posts[0].reviews[0].deliveries[0]).toMatchObject({ id: delivery.id, errorMessage });
      expect(workspace.posts[0].reviews[0].deliveries[0]).not.toHaveProperty("errorDetails");
    }
  },
);

describe("a failed team delivery", () => {
  /** Two approved accounts, where the first dispatch ends with the given result for the second one. */
  async function failedDelivery(
    failure: Partial<Awaited<ReturnType<typeof postToAccounts>>[number]>,
    firstOk: boolean,
  ) {
    const { id: postId, revision } = await setup(true);
    const first = await prisma.connectedAccount.findFirstOrThrow({ where: { workspaceId: wid } });
    const second = await prisma.connectedAccount.create({
      data: { userId: admin.id, workspaceId: wid, platform: "x", platformAccountId: "second", accessToken: "fixture" },
    });
    await send(editor, {
      action: "edit",
      postId,
      revision,
      ...fields,
      variants: [
        { ...fields.variants[0], accountId: first.id },
        { ...fields.variants[0], platform: "x", accountId: second.id },
      ],
    });
    const edited = await prisma.teamPost.findUniqueOrThrow({ where: { id: postId } });
    await send(editor, { action: "submit", postId, revision: edited.revision });
    const { currentReviewId } = await prisma.teamPost.findUniqueOrThrow({ where: { id: postId } });
    const reviewId = currentReviewId!;
    await send(viewer, { action: "decide", postId, reviewId, outcome: "approved", body: "" });
    await release(admin, wid, postId, reviewId);
    const delivery = await prisma.post.findFirstOrThrow({ where: { workspaceReviewId: reviewId } });
    await prisma.post.update({ where: { id: delivery.id }, data: { scheduledFor: new Date(0) } });
    const rejected = { success: false, error: "CREDENTIALS_ERROR", message: "Unauthorized" };
    jest.mocked(postToAccounts).mockImplementation(async (_user, _message, _media, ids) =>
      ids.map((accountId) => {
        const platform = accountId === first.id ? "linkedin" : "x";
        if (accountId === first.id && firstOk) return { accountId, platform, success: true, postId: "live" };
        return { accountId, platform, ...rejected, ...failure };
      }),
    );
    await dispatchDueScheduledPosts();
    expect((await prisma.post.findUniqueOrThrow({ where: { id: delivery.id } })).status).toBe("failed");
    jest.mocked(postToAccounts).mockClear();
    return { postId, reviewId, first, second, deliveryId: delivery.id };
  }
  const deliveryView = async (postId: string) => {
    const page = { postId, page: 1, limit: 1 };
    return (await readWorkspace(admin, wid, page, true)).posts[0].reviews[0].deliveries[0];
  };

  it("retries only the accounts that failed, and only for approvers", async () => {
    const { postId, reviewId, first, second, deliveryId } = await failedDelivery({}, true);
    expect(await deliveryView(postId)).toMatchObject({
      unsent: false,
      accounts: expect.arrayContaining([
        expect.objectContaining({ id: first.id, success: true }),
        expect.objectContaining({ id: second.id, success: false, reconnect: true, message: "Unauthorized" }),
      ]),
    });
    const { revision } = await prisma.teamPost.findUniqueOrThrow({ where: { id: postId } });
    await expect(send(admin, { action: "deletePost", postId, revision })).rejects.toMatchObject({ statusCode: 409 });
    await expect(send(editor, { action: "retry", postId, reviewId })).rejects.toMatchObject({ statusCode: 403 });
    expect(postToAccounts).not.toHaveBeenCalled();

    jest
      .mocked(postToAccounts)
      .mockImplementation(async (_user, _message, _media, ids) =>
        ids.map((accountId) => ({ accountId, platform: "x", success: true, postId: "second-try" })),
      );
    await Promise.allSettled([
      send(viewer, { action: "retry", postId, reviewId }),
      send(admin, { action: "retry", postId, reviewId }),
    ]);
    expect(jest.mocked(postToAccounts).mock.calls.map((call) => call[3])).toEqual([[second.id]]);
    expect(await prisma.post.findUniqueOrThrow({ where: { id: deliveryId } })).toMatchObject({
      status: "published",
      errorMessage: null,
      accountResults: { [first.id]: { postId: "live" }, [second.id]: { postId: "second-try" } },
    });
    expect(await prisma.teamEvent.count({ where: { postId, kind: "retried" } })).toBe(1);
    await expect(send(admin, { action: "retry", postId, reviewId })).rejects.toMatchObject({ statusCode: 409 });
  });

  it("publishes to connected accounts and names the one that was disconnected", async () => {
    const { postId, first, second, deliveryId } = await failedDelivery({}, false);
    await prisma.post.update({
      where: { id: deliveryId },
      data: { status: "scheduled", scheduledFor: new Date(0), accountResults: {}, errorMessage: null },
    });
    await prisma.connectedAccount.delete({ where: { id: second.id } });
    jest
      .mocked(postToAccounts)
      .mockImplementation(async (_user, _message, _media, ids) =>
        ids.map((accountId) => ({ accountId, platform: "linkedin", success: true, postId: "live" })),
      );
    await dispatchDueScheduledPosts();
    expect(jest.mocked(postToAccounts).mock.calls.map((call) => call[3])).toEqual([[first.id]]);
    const delivery = await deliveryView(postId);
    expect(delivery).toMatchObject({ status: "failed", unsent: false });
    expect(delivery.accounts).toEqual([
      expect.objectContaining({ id: first.id, success: true }),
      expect.objectContaining({ id: second.id, platform: "x", success: false, disconnected: true }),
    ]);
  });

  it("can go back to draft or be deleted when it reached no platform", async () => {
    const { postId, deliveryId } = await failedDelivery({}, false);
    expect(await deliveryView(postId)).toMatchObject({ unsent: true });
    const state = await prisma.teamState.findFirstOrThrow({ where: { workspaceId: wid, kind: "draft" } });
    let { revision } = await prisma.teamPost.findUniqueOrThrow({ where: { id: postId } });
    await send(admin, { action: "move", postId, revision, stateId: state.id });
    expect(await prisma.teamPost.findUniqueOrThrow({ where: { id: postId } })).toMatchObject({
      deliveredAt: null,
      currentReviewId: null,
      stateId: state.id,
    });
    expect(await prisma.post.count({ where: { id: deliveryId } })).toBe(0);
    ({ revision } = await prisma.teamPost.findUniqueOrThrow({ where: { id: postId } }));
    await send(admin, { action: "deletePost", postId, revision });
    expect(await prisma.teamPost.count({ where: { id: postId } })).toBe(0);
  });

  it("stays in place while an account's outcome is unknown", async () => {
    const { postId, deliveryId, second } = await failedDelivery({ error: "PUBLISH_OUTCOME_UNKNOWN" }, false);
    expect(await deliveryView(postId)).toMatchObject({ unsent: false });
    const { revision } = await prisma.teamPost.findUniqueOrThrow({ where: { id: postId } });
    await expect(send(admin, { action: "deletePost", postId, revision })).rejects.toMatchObject({ statusCode: 409 });
    // The stored result can be a plain failure while the checkpoint still says a request was sent.
    await prisma.post.update({ where: { id: deliveryId }, data: { accountResults: {} } });
    await prisma.publishCheckpoint.create({
      data: {
        postId: deliveryId,
        accountId: second.id,
        operation: "post",
        segment: 0,
        fingerprint: "sent",
        state: "started",
      },
    });
    expect(await deliveryView(postId)).toMatchObject({ unsent: false });
    await expect(send(admin, { action: "deletePost", postId, revision })).rejects.toMatchObject({ statusCode: 409 });
  });
});

it("serializes a decision racing a content edit and retains the exact submitted media", async () => {
  const { id: postId } = await setup(true);
  const account = await prisma.connectedAccount.findFirstOrThrow({ where: { workspaceId: wid } });
  const file = await saveFile(editor, wid, "review.png", Buffer.from("89504e470d0a1a0a", "hex"));
  await send(editor, {
    action: "edit",
    ...fields,
    variants: [{ ...fields.variants[0], accountId: account.id, fileIds: [file.id] }],
    postId,
    revision: 1,
  });
  await send(editor, { action: "submit", postId, revision: 2 });
  const open = await prisma.teamPost.findUniqueOrThrow({ where: { id: postId } });
  const attempts = await Promise.allSettled([
    send(editor, { action: "edit", ...fields, postId, revision: open.revision }),
    send(viewer, { action: "decide", postId, reviewId: open.currentReviewId, outcome: "approved", body: "" }),
  ]);
  expect(attempts.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  const review = await prisma.teamReview.findUniqueOrThrow({ where: { id: open.currentReviewId! } });
  expect(review.snapshot).toMatchObject({ variants: [{ fileIds: [file.id] }] });
  await expect(send(admin, { action: "removeFile", fileId: file.id })).rejects.toThrow("retained review");
  const saved = await prisma.teamPost.findUniqueOrThrow({ where: { id: postId }, include: { state: true } });
  if (saved.state.kind === "approved") {
    expect(saved.variants).toMatchObject([{ fileIds: [file.id] }]);
  } else {
    expect(saved.currentReviewId).toBeNull();
    await expect(release(admin, wid, postId, review.id)).rejects.toThrow();
  }
  await send(admin, { action: "remove", userId: viewer.id });
  await expect(readFile(viewer, wid, file.id)).rejects.toThrow();
  expect(await readFile(admin, wid, file.id)).toMatchObject({ id: file.id });
});

it("retains a file shared by two account variants and audits cancellation", async () => {
  const { id: postId } = await setup();
  const previousBase = process.env.S3_STORAGE_BASE_URL;
  process.env.S3_STORAGE_BASE_URL = "https://media.example.invalid";
  try {
    jest.mocked(uploadFromBuffer).mockImplementation(async (_bytes, key) => "https://media.example.invalid/" + key);
    const file = await saveFile(editor, wid, "launch.jpg", Buffer.from("ffd8ffe0", "hex"));
    const unused = await saveFile(editor, wid, "unused.jpg", Buffer.from("ffd8ffe0", "hex"));
    await send(admin, { action: "removeFile", fileId: unused.id });
    await expect(readFile(admin, wid, unused.id)).rejects.toThrow();
    const variants = [];
    for (const platform of ["instagram", "linkedin"]) {
      const account = await prisma.connectedAccount.create({
        data: {
          userId: admin.id,
          workspaceId: wid,
          platform,
          platformAccountId: platform + "-studio",
          accessToken: "fixture",
        },
      });
      variants.push({ ...fields.variants[0], platform, accountId: account.id, fileIds: [file.id] });
    }
    await send(admin, { action: "edit", postId, revision: 1, ...fields, variants });
    await send(editor, { action: "submit", postId, revision: 2 });
    const reviewId = (await prisma.teamPost.findUniqueOrThrow({ where: { id: postId } })).currentReviewId!;
    await send(viewer, { action: "decide", postId, reviewId, outcome: "approved", body: "" });
    await release(admin, wid, postId, reviewId);
    const deliveries = await prisma.post.findMany({ where: { workspaceReviewId: reviewId }, include: { media: true } });
    expect(deliveries).toHaveLength(1);
    expect(uploadFromBuffer).toHaveBeenCalledTimes(1);
    expect(
      Object.values(deliveries[0].accountOverrides as Record<string, { media: { url: string }[] }>).map(
        (override) => override.media[0].url,
      ),
    ).toEqual(
      Array.from({ length: 2 }).fill("https://media.example.invalid/" + jest.mocked(uploadFromBuffer).mock.calls[0][1]),
    );
    const sharedKey = jest.mocked(uploadFromBuffer).mock.calls[0][1];
    await prisma.storageDeletion.update({ where: { key: sharedKey }, data: { dueAt: new Date(0) } });
    await collectUnusedStorage();
    expect(jest.mocked(deleteFromStorage).mock.calls.map(([key]) => key)).not.toContain(sharedKey);
    await new PostsModel(admin.id).deletePost(deliveries[0].id);
    expect(await prisma.teamEvent.count({ where: { postId, reviewId, kind: "delivery removed" } })).toBe(1);
    // Owner erasure cascades to originals, reviews and remaining deliveries in one statement.
    await prisma.user.delete({ where: { id: admin.id } });
    expect(await prisma.teamReview.count({ where: { id: reviewId } })).toBe(0);
    expect(await prisma.teamFile.count({ where: { id: file.id } })).toBe(0);
  } finally {
    if (previousBase === undefined) delete process.env.S3_STORAGE_BASE_URL;
    else process.env.S3_STORAGE_BASE_URL = previousBase;
  }
});

it("stores the same native identity independently in Personal and two workspaces", async () => {
  const first = await createWorkspace(admin, { ...newTeam, name: "First" });
  const second = await createWorkspace(admin, { ...newTeam, name: "Second" });
  const connection = {
    userId: admin.id,
    platform: "instagram",
    platformAccountId: "shared-native",
    accessToken: "initial",
    refreshToken: null,
    expiresAt: null,
    scope: null,
    username: "brand",
    displayName: "Brand",
    email: null,
    profilePicture: null,
  };
  await upsertConnectedAccount(connection);
  await upsertConnectedAccount({ ...connection, workspaceId: first.id });
  const firstAccount = await prisma.connectedAccount.findFirstOrThrow({ where: { workspaceId: first.id } });
  await upsertConnectedAccount({ ...connection, workspaceId: second.id });
  await upsertConnectedAccount({
    ...connection,
    workspaceId: first.id,
    reconnectAccountId: firstAccount.id,
    displayName: "Renamed in First",
  });
  await expect(
    upsertConnectedAccount({ ...connection, workspaceId: second.id, reconnectAccountId: firstAccount.id }),
  ).rejects.toThrow("Choose the same account");
  expect(await prisma.connectedAccount.count({ where: { userId: admin.id } })).toBe(3);
  const firstDetail = await readWorkspace(admin, first.id);
  const secondDetail = await readWorkspace(admin, second.id);
  expect(firstDetail.accounts).toMatchObject([{ id: firstAccount.id, displayName: "Renamed in First" }]);
  expect(secondDetail.accounts).toMatchObject([{ displayName: "Brand" }]);
  await expect(workspaceConnections(other.id, first.id)).rejects.toMatchObject({ statusCode: 404 });
  const personal = await prisma.connectedAccount.findFirstOrThrow({ where: { userId: admin.id, workspaceId: null } });
  await expect(
    runCommand(
      admin,
      first.id,
      commandSchema.parse({
        action: "createPost",
        ...fields,
        variants: [{ ...fields.variants[0], platform: "instagram", accountId: personal.id }],
      }) as Parameters<typeof runCommand>[2],
    ),
  ).rejects.toThrow("Connected destination unavailable");
});

it("allows editors to update a legacy destination without releasing through Personal", async () => {
  const { id: postId } = await setup();
  const account = await prisma.connectedAccount.create({
    data: { userId: admin.id, platform: "linkedin", platformAccountId: "legacy-brand", accessToken: "fixture" },
  });
  const destination = { platformAccountId: account.platformAccountId, label: "Legacy brand" };
  const variant = { ...fields.variants[0], accountId: account.id };
  await prisma.teamPost.update({ where: { id: postId }, data: { variants: [{ ...variant, destination }] } });

  await send(editor, {
    action: "edit",
    postId,
    revision: 1,
    ...fields,
    variants: [{ ...variant, caption: "Updated" }],
  });
  const edited = await prisma.teamPost.findUniqueOrThrow({ where: { id: postId } });
  expect(edited.variants).toMatchObject([{ accountId: account.id, caption: "Updated", destination }]);
  await expect(send(editor, { action: "submit", postId, revision: edited.revision })).rejects.toThrow(
    "A selected account is unavailable",
  );
});

it("retains analytics for old team deliveries under the publishing connection", async () => {
  const { id: postId } = await setup(true);
  await send(editor, { action: "submit", postId, revision: 1 });
  const reviewId = (await prisma.teamPost.findUniqueOrThrow({ where: { id: postId } })).currentReviewId!;
  const account = await prisma.connectedAccount.create({
    data: { userId: admin.id, platform: "instagram", platformAccountId: "legacy-profile", accessToken: "fixture" },
  });
  const delivery = await prisma.post.create({
    data: {
      workspaceReviewId: reviewId,
      userId: admin.id,
      message: "Legacy team delivery",
      status: "published",
      publishedAt: new Date(Date.now() - 60_000),
      accounts: { connect: { id: account.id } },
      accountResults: {
        [account.id]: { accountId: account.id, platform: "instagram", postId: "legacy-native-post", success: true },
      },
    },
  });
  await ensureAnalyticsRowsForUser(admin.id, { postIds: [delivery.id] });
  const personal = await listPostAnalytics(admin.id, { period: "last_7d" });
  expect(personal.posts).toMatchObject([{ postId: delivery.id, teamPostId: postId, teamWorkspaceId: wid }]);
  const team = await listPostAnalytics(admin.id, { period: "last_7d", workspaceId: wid });
  expect(team.posts).toEqual([]);
});

it("isolates per-post and account MCP analytics between team and Personal", async () => {
  const { id: postId } = await setup(true);
  await prisma.userFeature.create({ data: { userId: admin.id, feature: "POST_ANALYTICS" } });
  await send(editor, { action: "submit", postId, revision: 1 });
  const workspace = await readWorkspace(admin, wid, { postId, page: 1, limit: 1 });
  expect(workspace.pagination).toMatchObject({ total: 1, limit: 1 });
  const reviewId = workspace.posts[0].currentReviewId;
  const account = await prisma.connectedAccount.create({
    data: {
      userId: admin.id,
      workspaceId: wid,
      platform: "instagram",
      platformAccountId: "team-instagram",
      accessToken: "fixture",
    },
  });
  const personalAccount = await prisma.connectedAccount.create({
    data: { userId: admin.id, platform: "instagram", platformAccountId: "personal-instagram", accessToken: "fixture" },
  });
  const delivery = await prisma.post.create({
    data: {
      workspaceReviewId: reviewId,
      userId: admin.id,
      message: "Team delivery",
      status: "published",
      publishedAt: new Date(),
      accounts: { connect: { id: account.id } },
      accountResults: {
        [account.id]: { accountId: account.id, platform: "instagram", postId: "team-native-post", success: true },
      },
    },
  });

  const access = { teamWorkspacesEnabled: true, scope: "posts:read accounts:read" };
  const scoped = { workspaceId: wid, refresh: "none" as const };
  const teamPost = await getPostAnalyticsTool(admin.id, { ...scoped, postIds: [delivery.id] }, access);
  expect(teamPost.result.posts).toMatchObject([{ postId: delivery.id, accounts: [{ accountId: account.id }] }]);
  const personalPost = await getPostAnalyticsTool(admin.id, { postIds: [delivery.id], refresh: "none" });
  expect(personalPost.result).toMatchObject({ posts: [], notFound: [delivery.id] });
  const teamAccounts = await getAccountAnalyticsTool(admin.id, scoped, access);
  expect(teamAccounts.result.accounts.map(({ accountId }) => accountId)).toEqual([account.id]);
  const personalAccounts = await getAccountAnalyticsTool(admin.id, { refresh: "none" });
  expect(personalAccounts.result.accounts.map(({ accountId }) => accountId)).toEqual([personalAccount.id]);
});

it("shows only the selected workspace in the schedule and distinguishes planned posts from deliveries", async () => {
  const first = await setup(true);
  const firstWorkspace = wid;
  const secondWorkspace = await createWorkspace(admin, { ...newTeam, name: "Studio" });
  await runCommand(
    admin,
    secondWorkspace.id,
    commandSchema.parse({ action: "createPost", ...fields, title: "Studio post" }) as Extract<
      ReturnType<typeof commandSchema.parse>,
      { action: "createPost" }
    >,
  );
  const access = { teamWorkspacesEnabled: true, scope: "posts:read posts:write" };
  const input = { view: "day" as const, date: "2035-01-01", timeZone: "UTC" };

  const team = await getSchedule(admin.id, { ...input, workspaceId: firstWorkspace }, access);
  expect(team.workspace?.id).toBe(firstWorkspace);
  expect(team.workspaceChoices?.map(({ id }) => id)).toEqual([null, firstWorkspace, secondWorkspace.id]);
  expect(team.days[0].entries).toMatchObject([{ postId: first.id, status: "draft", workflowState: "Draft" }]);
  expect(team.summary).toMatchObject({ scheduledCount: 0, plannedCount: 1, openSlotCount: 0 });
  expect(team.workspacePermissions?.canSchedule).toBe(true);
  const readOnlyCalendar = await getSchedule(
    admin.id,
    { ...input, workspaceId: firstWorkspace },
    { ...access, scope: "posts:read" },
  );
  expect(readOnlyCalendar.workspacePermissions).toEqual({
    canReadAccounts: true,
    canEdit: false,
    canApprove: false,
    canSchedule: false,
  });
  await send(editor, { action: "submit", postId: first.id, revision: first.revision });
  const reviewId = (await prisma.teamPost.findUniqueOrThrow({ where: { id: first.id } })).currentReviewId;
  await send(viewer, { action: "decide", postId: first.id, reviewId, outcome: "approved", body: "" });
  await send(admin, { action: "release", postId: first.id, reviewId });
  const released = await getSchedule(admin.id, { ...input, workspaceId: firstWorkspace }, access);
  expect(released.days[0].entries).toMatchObject([{ postId: first.id, status: "scheduled" }]);
  expect(released.summary).toMatchObject({ scheduledCount: 1, plannedCount: 0 });
  const delivery = await prisma.post.findFirstOrThrow({ where: { workspaceReviewId: reviewId } });
  await new PostsModel(admin.id).deletePost(delivery.id);
  const canceled = await getSchedule(admin.id, { ...input, workspaceId: firstWorkspace }, access);
  expect(canceled.days[0].entries).toEqual([]);
  expect(canceled.summary).toMatchObject({ scheduledCount: 0, failedCount: 0, canceledCount: 0 });
  const direct = await readWorkspace(admin, firstWorkspace, { postId: first.id, page: 1, limit: 1 });
  expect(direct.posts).toMatchObject([{ id: first.id, currentReviewId: reviewId }]);
  // The web client sees the same serialized workspace when loading the direct URL.
  const browserWorkspace = (await Response.json(direct).json()) as Parameters<typeof workspacePostStatus>[0];
  const item = browserWorkspace.posts[0];
  expect(deliveryStatus(item)).toBe("canceled");
  expect(workspacePostStatus(browserWorkspace, item, item).label).toBe("Canceled");
  await expect(send(admin, { action: "release", postId: first.id, reviewId })).rejects.toThrow(
    "This delivery was canceled",
  );

  const personal = await getSchedule(admin.id, input, access);
  expect(personal.workspace?.id).toBeNull();
  expect(personal.canReadAccounts).toBe(false);
  expect(personal).not.toHaveProperty("workspacePermissions");
  expect(personal.days[0].entries.filter((entry) => entry.kind === "post")).toEqual([]);
  await expect(getSchedule(admin.id, { ...input, workspaceId: firstWorkspace })).rejects.toMatchObject({
    statusCode: 404,
  });
  await expect(getSchedule(other.id, { ...input, workspaceId: firstWorkspace }, access)).rejects.toMatchObject({
    statusCode: 404,
  });
});

it.each([false, true])("schedules a Personal post through MCP with team workspaces enabled: %s", async (enabled) => {
  if (enabled) await createWorkspace(admin, newTeam);
  const account = await prisma.connectedAccount.create({
    data: encryptConnectedAccountSecrets({
      userId: admin.id,
      platform: "linkedin",
      platformAccountId: "personal-profile",
      accessToken: "fixture",
    }),
  });
  const server = new McpServer({ name: "personal-scheduling", version: "1" });
  registerTools(server, {
    userId: admin.id,
    scope: DEFAULT_MCP_SCOPE,
    teamWorkspacesEnabled: enabled,
    workspaceActor: admin,
  });
  const client = new Client({ name: "chatgpt-fixture", version: "1" });
  const [local, remote] = InMemoryTransport.createLinkedPair();
  await server.connect(remote);
  await client.connect(local);
  const day = { view: "day", date: "2035-01-01", timeZone: "UTC" };
  try {
    for (const name of ["get_schedule", "show_schedule"]) {
      const before = await client.callTool({ name, arguments: day });
      expect(before).toMatchObject({ structuredContent: { canReadAccounts: true, summary: { scheduledCount: 0 } } });
      expect(before.structuredContent).not.toHaveProperty("workspacePermissions");
    }
    const scheduled = await client.callTool({
      name: "create_post",
      arguments: {
        accountIds: [account.id],
        message: "Personal LinkedIn post",
        postingMode: "schedule",
        scheduledFor: fields.plannedAt,
        idempotencyKey: "personal-after-calendar",
      },
    });
    expect(scheduled).toMatchObject({ structuredContent: { post: { status: "scheduled" } } });
    const calendar = await client.callTool({ name: "get_schedule", arguments: day });
    expect(calendar).toMatchObject({ structuredContent: { summary: { scheduledCount: 1 } } });
  } finally {
    await Promise.all([client.close(), server.close()]);
  }
});

it("runs the workspace tool's real draft, approval and release handlers under three roles", async () => {
  await setup(true);
  const account = await prisma.connectedAccount.findFirstOrThrow({ where: { workspaceId: wid } });
  async function connect(actor: Actor, readOnly: boolean, scope: string) {
    const server = new McpServer({ name: "team-test", version: "1" });
    registerWorkspaceTools(
      server,
      {
        userId: actor.id,
        workspaceActor: actor,
        teamWorkspacesEnabled: true,
        scope,
        readOnly,
      },
      (error) => ({ isError: true, content: [{ type: "text", text: String(error) }] }),
    );
    const client = new Client({ name: "team-test-client", version: "1" });
    const [local, remote] = InMemoryTransport.createLinkedPair();
    await server.connect(remote);
    await client.connect(local);
    return { client, server };
  }
  const clients = await Promise.all([
    connect(editor, true, "posts:write"),
    connect(viewer, true, "posts:read posts:write"),
    connect(admin, false, "posts:read posts:write"),
  ]);
  const [editorClient, reviewerClient, ownerClient] = clients.map(({ client }) => client);
  const update = (client: Client, command: Record<string, unknown>) =>
    client.callTool({ name: "update_workspace_post", arguments: { workspaceId: wid, command } });
  try {
    const created = await update(editorClient, {
      action: "createPost",
      ...fields,
      title: "Created through MCP",
      variants: [
        {
          ...fields.variants[0],
          accountId: account.id,
          destination: { label: "Launch brand", platformAccountId: account.platformAccountId },
        },
      ],
    });
    expect(created).toMatchObject({ structuredContent: { postId: expect.any(String) } });
    const postId = (created.structuredContent as { postId: string }).postId;
    const submitted = await update(editorClient, { action: "submit", postId, revision: 1 });
    expect(submitted).toMatchObject({ structuredContent: { id: expect.any(String) } });
    const reviewId = (submitted.structuredContent as { id: string }).id;
    const decide = { action: "decide", postId, reviewId, outcome: "approved", body: "" };
    expect(await update(editorClient, decide)).toMatchObject({ isError: true });
    expect(await update(reviewerClient, decide)).toMatchObject({ structuredContent: { action: "decide" } });
    expect(
      await prisma.post.count({ where: { workspaceReviewId: reviewId, status: "scheduled", userId: admin.id } }),
    ).toBe(1);
    expect(await update(ownerClient, { action: "deletePost", postId, revision: 4 })).toMatchObject({
      structuredContent: { action: "deletePost" },
    });
    expect(await prisma.post.count({ where: { workspaceReviewId: reviewId } })).toBe(0);
  } finally {
    await Promise.all(clients.flatMap(({ client, server }) => [client.close(), server.close()]));
  }
});

it("keeps destinationless legacy drafts and reviews, with no way to publish them", async () => {
  const { id: postId, revision } = await setup();
  await expect(send(editor, { action: "submit", postId, revision })).rejects.toThrow(
    "Choose a connected workspace account",
  );
  const workspace = await readWorkspace(admin, wid);
  const review = await prisma.teamReview.create({ data: { postId, requestedBy: editor.id, snapshot: fields } });
  await prisma.teamPost.update({
    where: { id: postId },
    data: { stateId: workspace.states.find((state) => state.kind === "review")!.id, currentReviewId: review.id },
  });
  await expect(
    send(viewer, { action: "decide", postId, reviewId: review.id, outcome: "approved", body: "" }),
  ).rejects.toThrow("Choose a connected workspace account");
  await prisma.teamReview.update({ where: { id: review.id }, data: { outcome: "approved" } });
  await prisma.teamPost.update({
    where: { id: postId },
    data: { stateId: workspace.states.find((state) => state.kind === "approved")!.id },
  });
  await expect(release(admin, wid, postId, review.id)).rejects.toThrow("Choose a connected workspace account");
  expect(await prisma.teamPost.findUnique({ where: { id: postId } })).toMatchObject({ deliveredAt: null });
  expect(await prisma.post.count({ where: { workspaceReviewId: review.id } })).toBe(0);
  expect(await prisma.teamEvent.count({ where: { postId, kind: "published natively" } })).toBe(0);
});

it("checks the approved account identity again before approval and scheduling", async () => {
  const { id: postId, revision } = await setup(true);
  const account = await prisma.connectedAccount.findFirstOrThrow({ where: { workspaceId: wid } });
  await send(editor, { action: "submit", postId, revision });
  const { currentReviewId: reviewId } = await prisma.teamPost.findUniqueOrThrow({ where: { id: postId } });
  const approve = { action: "decide", postId, reviewId, outcome: "approved", body: "" };
  expect(() => send(viewer, { ...approve, outcome: "changes", body: "  " })).toThrow("Describe the changes");
  await prisma.connectedAccount.update({ where: { id: account.id }, data: { platformAccountId: "different" } });
  await expect(send(viewer, approve)).rejects.toThrow("A selected account is unavailable");
  await prisma.connectedAccount.update({
    where: { id: account.id },
    data: { platformAccountId: account.platformAccountId },
  });
  await send(viewer, approve);
  await prisma.connectedAccount.delete({ where: { id: account.id } });
  await expect(release(admin, wid, postId, reviewId!)).rejects.toThrow("A selected account is unavailable");
  expect(await prisma.teamPost.findUnique({ where: { id: postId } })).toMatchObject({ deliveredAt: null });
});

it("does not switch the account identity while saving an unrelated edit", async () => {
  const { id: postId, revision } = await setup(true);
  const account = await prisma.connectedAccount.findFirstOrThrow({ where: { workspaceId: wid } });
  const platform = fields.variants[0];
  await prisma.connectedAccount.update({ where: { id: account.id }, data: { platformAccountId: "replacement" } });
  await send(editor, {
    ...fields,
    action: "edit",
    postId,
    revision,
    variants: [{ ...platform, accountId: account.id, caption: "Updated" }],
  });
  const saved = await prisma.teamPost.findUniqueOrThrow({ where: { id: postId } });
  expect(saved.variants).toMatchObject([{ destination: { platformAccountId: account.platformAccountId } }]);
  await expect(send(editor, { action: "submit", postId, revision: saved.revision })).rejects.toThrow(
    "account is unavailable",
  );
  await send(editor, {
    ...fields,
    action: "edit",
    postId,
    revision: saved.revision,
    variants: [
      { ...platform, accountId: account.id, destination: { label: "Replacement", platformAccountId: "replacement" } },
    ],
  });
  await expect(send(editor, { action: "submit", postId, revision: saved.revision + 1 })).resolves.toBeDefined();
});

it("rejects other workspace, personal, and wrong-platform destinations from editors", async () => {
  await setup();
  const otherWorkspace = await createWorkspace(admin, { ...newTeam, name: "Other workspace" });
  for (const destination of [
    { workspaceId: null, platform: "linkedin" },
    { workspaceId: otherWorkspace.id, platform: "linkedin" },
    { workspaceId: wid, platform: "instagram" },
  ]) {
    const account = await prisma.connectedAccount.create({
      data: { ...destination, userId: admin.id, platformAccountId: "separate-account", accessToken: "fixture" },
    });
    await expect(
      send(editor, {
        ...fields,
        action: "createPost",
        variants: [{ ...fields.variants[0], accountId: account.id }],
      }),
    ).rejects.toThrow("Connected destination unavailable");
  }
});

it("stops an old review from scheduling after its planned time has passed", async () => {
  const { id: postId, revision } = await setup(true);
  await send(editor, { action: "submit", postId, revision });
  const { currentReviewId: reviewId } = await prisma.teamPost.findUniqueOrThrow({ where: { id: postId } });
  const review = await prisma.teamReview.findUniqueOrThrow({ where: { id: reviewId! } });
  await prisma.teamReview.update({
    where: { id: review.id },
    data: { snapshot: { ...snapshotSchema.parse(review.snapshot), plannedAt: "2020-01-01T00:00:00.000Z" } },
  });
  await expect(send(viewer, { action: "decide", postId, reviewId, outcome: "approved", body: "" })).rejects.toThrow(
    "Choose a future publication time",
  );
  const approved = await prisma.teamState.findFirstOrThrow({ where: { workspaceId: wid, kind: "approved" } });
  await prisma.teamReview.update({ where: { id: review.id }, data: { outcome: "approved" } });
  await prisma.teamPost.update({ where: { id: postId }, data: { stateId: approved.id } });
  await expect(release(admin, wid, postId, review.id)).rejects.toThrow("Choose a future publication time");
});

it("approves an untimed draft, schedules without another review and returns to draft", async () => {
  const post = await setup(true);
  const postId = post.id;
  await send(editor, { action: "edit", postId, revision: 1, ...fields, variants: post.variants, plannedAt: null });
  const approve = { action: "approve", postId, revision: 2 } as const;
  await expect(applyWorkspaceCommand(editor, wid, approve)).rejects.toThrow();
  const { id } = await applyWorkspaceCommand(viewer, wid, approve);
  expect(await prisma.post.count({ where: { workspaceReviewId: id } })).toBe(0);
  await applyWorkspaceCommand(editor, wid, { action: "release", postId, reviewId: id!, plannedAt: fields.plannedAt });
  expect(await prisma.post.count({ where: { workspaceReviewId: id } })).toBe(1);
  await send(editor, { action: "move", postId, revision: 4, stateId: post.stateId });
  expect(await prisma.post.count({ where: { workspaceReviewId: id } })).toBe(0);
  await applyWorkspaceCommand(admin, wid, { action: "approve", postId, revision: 5 });
  expect(await prisma.post.count({ where: { userId: admin.id } })).toBe(1);
  await send(editor, { action: "deletePost", postId, revision: 7 });
  expect(await prisma.post.count({ where: { userId: admin.id } })).toBe(0);
});

it("allows invited admins to manage connections and delete only their workspace", async () => {
  const post = await setup(true);
  const otherTeam = await createWorkspace(admin, newTeam);
  await prisma.userFeature.create({ data: { userId: editor.id, feature: "TEAM_WORKSPACES" } });
  const remove = { action: "deleteWorkspace", name: newTeam.name };
  await expect(send(editor, remove)).rejects.toThrow();
  await expect(workspaceConnections(editor.id, wid, "connect")).rejects.toThrow();
  await send(admin, { action: "member", userId: editor.id, role: "Admin", approver: false });
  expect(await workspaceConnections(editor.id, wid, "connect")).toMatchObject({
    userId: admin.id,
    canConnect: true,
    canManage: false,
  });
  await applyWorkspaceCommand(admin, wid, { action: "approve", postId: post.id, revision: 1 });
  await send(editor, remove);
  expect(await prisma.teamWorkspace.findUnique({ where: { id: wid } })).toBeNull();
  expect(await prisma.post.count({ where: { userId: admin.id } })).toBe(0);
  expect(await prisma.teamWorkspace.findUnique({ where: { id: otherTeam.id } })).toBeTruthy();
});

it("retains the same invite for delivery retry and records successful email delivery", async () => {
  wid = (await createWorkspace(admin, { ...newTeam, name: "Studio & Design" })).id;
  const cmd = { action: "invite", email: editor.email, role: "Editor", approver: true };
  await send(admin, cmd);
  const invite = await prisma.teamInvite.findFirstOrThrow({ where: { workspaceId: wid } });
  jest
    .mocked(sendNotificationEmail)
    .mockRejectedValueOnce(new Error("provider unreachable"))
    .mockResolvedValueOnce("confirmed");
  await expect(deliverWorkspaceInvitation(invite.id)).resolves.toBe(false);
  await send(admin, cmd);
  expect(await prisma.teamInvite.count({ where: { workspaceId: wid } })).toBe(1);
  expect(await prisma.teamInvite.findUniqueOrThrow({ where: { id: invite.id } })).toMatchObject({ emailSentAt: null });
  const retry = await send(admin, { action: "resendInvite", inviteId: invite.id });
  expect(retry).toMatchObject({ id: invite.id });
  await expect(deliverWorkspaceInvitation(invite.id)).resolves.toBe(true);
  const delivered = await prisma.teamInvite.findUniqueOrThrow({ where: { id: invite.id } });
  expect(delivered.emailSentAt).toBeInstanceOf(Date);
  expect(jest.mocked(sendNotificationEmail)).toHaveBeenLastCalledWith(
    expect.objectContaining({
      to: editor.email,
      html: expect.stringContaining("Studio &amp; Design"),
      text: expect.stringContaining(`/workspace-invitation?team=${wid}&invite=${invite.id}`),
    }),
    `workspace-invite/${invite.id}`,
  );
  await expect(deliverWorkspaceInvitation(delivered.id)).resolves.toBe(true);
  expect(sendNotificationEmail).toHaveBeenCalledTimes(2);
});

it("converts workspace logos to bounded WebP and persists custom colors", async () => {
  const png = await sharp({ create: { width: 32, height: 32, channels: 3, background: "#CB5AD3" } })
    .png()
    .toBuffer();
  await expect(normalizeWorkspaceLogo("data:image/png;base64,YmFk")).rejects.toThrow("valid PNG");
  wid = (await createWorkspace(admin, newTeam)).id;
  await send(admin, {
    action: "settings",
    ...newTeam,
    color: "#CB5AD3",
    logo: `data:image/png;base64,${png.toString("base64")}`,
  });
  const saved = await readWorkspace(admin, wid);
  expect(saved.color).toBe("#cb5ad3");
  expect(saved.logo).toMatch(/^data:image\/webp;base64,/);
  await send(admin, { action: "settings", ...newTeam, color: "indigo", logo: null });
  expect((await readWorkspace(admin, wid)).logo).toBeNull();
});

it("hands shared accounts, deliveries, and history to the remaining admin when the owner is removed", async () => {
  const post = await setup();
  await expect(send(admin, { action: "remove", userId: admin.id })).rejects.toThrow("last admin");
  await send(admin, { action: "member", userId: editor.id, role: "Admin", approver: true });
  await prisma.userFeature.create({ data: { userId: editor.id, feature: "TEAM_WORKSPACES" } });

  const teamAccount = await prisma.connectedAccount.create({
    data: {
      userId: admin.id,
      workspaceId: wid,
      platform: "linkedin",
      platformAccountId: "team",
      accessToken: "fixture",
    },
  });
  const personalAccount = await prisma.connectedAccount.create({
    data: { userId: admin.id, platform: "linkedin", platformAccountId: "personal", accessToken: "fixture" },
  });
  const review = await prisma.teamReview.create({
    data: { postId: post.id, snapshot: {}, requestedBy: admin.id, outcome: "approved" },
  });
  const previousBase = process.env.S3_STORAGE_BASE_URL;
  process.env.S3_STORAGE_BASE_URL = "https://media.example.invalid";
  const key = generateFileKey(admin.id, "workspace.png");
  const url = `https://media.example.invalid/${key}`;
  try {
    const delivery = await prisma.post.create({
      data: {
        userId: admin.id,
        workspaceReviewId: review.id,
        message: "From the workspace",
        status: "pending",
        accounts: { connect: { id: teamAccount.id } },
        media: { create: { url, type: "image", filename: "workspace.png", size: 100 } },
      },
    });
    await prisma.storageDeletion.create({ data: { key, userId: admin.id, dueAt: new Date(0) } });
    const item = await prisma.socialActivityItem.create({
      data: {
        userId: admin.id,
        accountId: teamAccount.id,
        postId: delivery.id,
        platform: "linkedin",
        kind: "comment",
        body: "A comment",
        nativeId: "a-comment",
        nativePostId: "a-post",
        eventAt: new Date(),
      },
    });
    await prisma.socialActivityReply.create({
      data: {
        userId: admin.id,
        accountId: teamAccount.id,
        activityItemId: item.id,
        idempotencyKey: "previous-reply",
        body: "Reply",
        status: "sent",
      },
    });
    await expect(send(editor, { action: "remove", userId: admin.id })).rejects.toThrow("current publishing run");
    expect((await prisma.teamWorkspace.findUniqueOrThrow({ where: { id: wid } })).creatorId).toBe(admin.id);
    await prisma.post.update({ where: { id: delivery.id }, data: { status: "scheduled" } });
    await send(editor, { action: "remove", userId: admin.id });
    await expect(readWorkspace(admin, wid)).rejects.toThrow("Workspace not found");
    await expect(workspaceConnections(editor.id, wid, true)).resolves.toMatchObject({ userId: editor.id });
    expect(await prisma.connectedAccount.findUnique({ where: { id: teamAccount.id } })).toMatchObject({
      userId: editor.id,
    });
    expect(await prisma.connectedAccount.findUnique({ where: { id: personalAccount.id } })).toMatchObject({
      userId: admin.id,
    });
    expect(await prisma.post.findUnique({ where: { id: delivery.id } })).toMatchObject({
      userId: editor.id,
      storageOwnerId: admin.id,
    });
    expect(
      await prisma.socialActivityItem.findUnique({ where: { id: item.id }, include: { replies: true } }),
    ).toMatchObject({ userId: editor.id, replies: [{ userId: editor.id, status: "sent" }] });

    jest.mocked(deleteFromStorage).mockClear();
    await collectUnusedStorage();
    expect(jest.mocked(deleteFromStorage).mock.calls.map(([key]) => key)).not.toContain(key);
    await new PostsModel(editor.id).deletePost(delivery.id);
    await prisma.storageDeletion.update({ where: { key }, data: { dueAt: new Date(0) } });
    await collectUnusedStorage();
    expect(jest.mocked(deleteFromStorage).mock.calls.map(([key]) => key)).toContain(key);
  } finally {
    if (previousBase === undefined) delete process.env.S3_STORAGE_BASE_URL;
    else process.env.S3_STORAGE_BASE_URL = previousBase;
  }
});

it("keeps an admin when two admins try to remove each other concurrently", async () => {
  await setup();
  await send(admin, { action: "member", userId: editor.id, role: "Admin", approver: true });
  const results = await Promise.allSettled([
    send(admin, { action: "remove", userId: editor.id }),
    send(editor, { action: "remove", userId: admin.id }),
  ]);
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  const admins = await prisma.teamMember.findMany({ where: { workspaceId: wid, role: "Admin" } });
  expect(admins).toHaveLength(1);
  expect((await prisma.teamWorkspace.findUniqueOrThrow({ where: { id: wid } })).creatorId).toBe(admins[0].userId);
});

it("lets the owner remove themself once another member is an admin", async () => {
  await setup();
  await prisma.teamInvite.create({
    data: {
      workspaceId: wid,
      email: "pending@example.test",
      role: "Admin",
      approver: true,
      expiresAt: new Date(Date.now() + 60_000),
    },
  });
  await expect(send(admin, { action: "remove", userId: admin.id })).rejects.toThrow("last admin");
  await send(admin, { action: "member", userId: editor.id, role: "Admin", approver: true });

  await send(admin, { action: "remove", userId: admin.id });

  expect(await readWorkspace(editor, wid)).toMatchObject({ creatorId: editor.id, member: { role: "Admin" } });
  await expect(readWorkspace(admin, wid)).rejects.toThrow("Workspace not found");
});

it("lists every Personal platform and schedules duplicate-platform accounts in a single approved post", async () => {
  const { id: postId } = await setup();
  const accounts = await Promise.all(
    [...PlatformSchema.options, "x"].map((platform, i) =>
      prisma.connectedAccount.create({
        data: {
          userId: admin.id,
          workspaceId: wid,
          platform: i === 0 ? "twitter" : platform,
          platformAccountId: "parity-" + i,
          accessToken: "fixture",
        },
      }),
    ),
  );
  const workspace = await readWorkspace(editor, wid);
  expect(workspace.accounts.map(({ id }) => id).sort()).toEqual(
    accounts
      .filter((a) => a.platform !== "youtube")
      .map(({ id }) => id)
      .sort(),
  );
  const web = await readWorkspace(editor, wid, undefined, true);
  expect(web.accounts.map(({ id }) => id).sort()).toEqual(accounts.map(({ id }) => id).sort());
  const xAccounts = [accounts[0], accounts.at(-1)!];
  const xVariants = xAccounts.map((account, i) => ({
    platform: "x",
    accountId: account.id,
    caption: "Root " + i,
    fileIds: [],
    options: {},
    thread: [{ message: "Reply " + i, fileIds: [] }],
  }));
  const youtube = accounts.find((account) => account.platform === "youtube")!;
  const file = await saveFile(editor, wid, "demo.mp4", Buffer.from("00000010667479706d70343200000000", "hex"));
  const thumbnail = await saveFile(editor, wid, "cover.png", Buffer.from("89504e470d0a1a0a", "hex"));
  const variants = [
    ...xVariants,
    {
      platform: "youtube",
      accountId: youtube.id,
      caption: "A short video",
      fileIds: [file.id],
      thumbnailFileId: thumbnail.id,
      options: { title: "A short video", privacyStatus: "unlisted", selfDeclaredMadeForKids: false },
    },
  ];
  expect(() => snapshotSchema.parse({ ...fields, variants: [...variants, xVariants[0]] })).toThrow();
  await send(editor, {
    ...fields,
    action: "edit",
    postId,
    revision: 1,
    variants,
    repost: { enabled: true, delayHours: 2 },
  });
  await send(editor, { action: "submit", postId, revision: 2 });
  const reviewId = (await prisma.teamPost.findUniqueOrThrow({ where: { id: postId } })).currentReviewId!;
  await send(viewer, { action: "decide", postId, reviewId, outcome: "approved", body: "" });
  await expect(send(admin, { action: "removeFile", fileId: thumbnail.id })).rejects.toThrow("retained review");
  const thumbnailUrl = "https://media.example.invalid/cover.png";
  jest.mocked(uploadFromBuffer).mockResolvedValueOnce("https://media.example.invalid/demo.mp4");
  jest.mocked(uploadFromBuffer).mockResolvedValueOnce(thumbnailUrl);
  await release(admin, wid, postId, reviewId);
  const deliveries = await prisma.post.findMany({
    where: { workspaceReviewId: reviewId },
    include: { accounts: true },
  });
  expect(deliveries).toHaveLength(1);
  expect(deliveries[0].accounts.map(({ id }) => id).sort()).toEqual(
    [...xAccounts.map(({ id }) => id), youtube.id].sort(),
  );
  expect(deliveries[0]).toMatchObject({
    repostEnabled: true,
    repostDelayHours: 2,
    accountOptions: { [youtube.id]: { ...variants[2].options, thumbnailUrl } },
    accountOverrides: Object.fromEntries(
      xAccounts.map((account, i) => [
        account.id,
        {
          message: "Root " + i,
          thread: [{ message: "Reply " + i, media: [] }],
        },
      ]),
    ),
  });
});

it("stores larger private uploads and serves ranges across chunk boundaries", async () => {
  await setup();
  const directory = await mkdtemp(path.join(tmpdir(), "simplepost-workspace-test-"));
  try {
    const filename = path.join(directory, "clip.webm");
    const bytes = Buffer.alloc(9 * 1024 * 1024, 42);
    bytes.set(Buffer.from("1a45dfa3", "hex"));
    await writeFile(filename, bytes);
    const created = await saveFile(editor, wid, "clip.webm", filename);
    expect(created).toMatchObject({ mime: "video/webm", size: bytes.length });
    const stored = await readFile(viewer, wid, created.id);
    expect(stored.legacy).toBe(false);
    const offset = 4 * 1024 * 1024 - 2;
    expect(await fileRange(stored, offset, offset + 4)).toEqual(bytes.subarray(offset, offset + 4));
    await expect(readFile(other, wid, created.id)).rejects.toThrow();
    const { id } = await prisma.teamPost.findFirstOrThrow({ where: { workspaceId: wid } });
    await send(editor, {
      ...fields,
      action: "edit",
      postId: id,
      revision: 1,
      variants: [{ ...fields.variants[0], thread: [{ message: "Follow-up", fileIds: [created.id] }] }],
    });
    await expect(send(admin, { action: "removeFile", fileId: created.id })).rejects.toThrow(
      "This file belongs to a post",
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("restricts immediate publishing and scheduling to approvers and delivers once", async () => {
  const post = await setup(true);
  const create = (intent: "now" | "review" | "schedule") =>
    commandSchema.parse({
      action: "createPost",
      ...fields,
      variants: post.variants,
      plannedAt: intent === "now" ? null : fields.plannedAt,
      intent,
    });
  for (const intent of ["now", "schedule"] as const)
    await expect(applyWorkspaceCommand(editor, wid, create(intent))).rejects.toThrow();
  expect(await prisma.teamPost.count({ where: { workspaceId: wid } })).toBe(1);
  await applyWorkspaceCommand(editor, wid, create("review"));
  expect(await prisma.teamPost.count({ where: { workspaceId: wid, state: { kind: "review" } } })).toBe(1);
  expect(await prisma.post.count({ where: { userId: admin.id } })).toBe(0);
  await applyWorkspaceCommand(admin, wid, create("schedule"));
  expect(await prisma.post.count({ where: { userId: admin.id, status: "scheduled" } })).toBe(1);
  jest
    .mocked(postToAccounts)
    .mockClear()
    .mockImplementation(async (_userId, _message, _media, accountIds) =>
      accountIds.map((accountId) => ({ accountId, platform: "linkedin", success: true, postId: "published-now" })),
    );
  const receipt = await applyWorkspaceCommand(admin, wid, create("now"));
  expect(receipt).not.toHaveProperty("deliveryError");
  expect(await prisma.post.count({ where: { userId: admin.id, status: "published" } })).toBe(1);
  await dispatchDueScheduledPosts();
  expect(postToAccounts).toHaveBeenCalledTimes(1);
});

it("lets a different approver replace one queued version and return it to draft without allowing duplicate dispatch", async () => {
  const post = await setup(true);
  const { id } = await applyWorkspaceCommand(admin, wid, { action: "approve", postId: post.id, revision: 1 });
  const previous = await prisma.post.findFirstOrThrow({ where: { workspaceReviewId: id! } });
  const edit = commandSchema.parse({
    action: "edit",
    ...fields,
    postId: post.id,
    revision: 3,
    intent: "schedule",
    plannedAt: "2036-01-03T11:30:00Z",
    variants: [
      { ...fields.variants[0], caption: "Revised", accountId: (post.variants as { accountId: string }[])[0].accountId },
    ],
  });

  await expect(applyWorkspaceCommand(editor, wid, edit)).rejects.toThrow();
  await prisma.post.update({ where: { id: previous.id }, data: { status: "pending" } });
  await expect(applyWorkspaceCommand(viewer, wid, edit)).rejects.toThrow();
  await prisma.post.update({ where: { id: previous.id }, data: { status: "scheduled" } });
  expect(await applyWorkspaceCommand(viewer, wid, edit)).not.toHaveProperty("deliveryError");
  await expect(applyWorkspaceCommand(viewer, wid, edit)).rejects.toThrow();
  const deliveries = await prisma.post.findMany({ where: { userId: admin.id } });
  expect(deliveries).toHaveLength(1);
  expect(deliveries[0]).toMatchObject({
    status: "scheduled",
    message: "Revised",
    scheduledFor: new Date("2036-01-03T11:30:00Z"),
  });
  expect(deliveries[0].workspaceReviewId).not.toBe(id);
  const updated = await prisma.teamPost.findUniqueOrThrow({ where: { id: post.id } });
  await send(viewer, { action: "move", postId: post.id, stateId: post.stateId, revision: updated.revision });
  expect(await prisma.teamPost.findUnique({ where: { id: post.id } })).toMatchObject({
    deliveredAt: null,
    currentReviewId: null,
    stateId: post.stateId,
  });
  expect(await prisma.post.count({ where: { userId: admin.id } })).toBe(0);
});

it("creates an independent review for each recurring team post without granting approval", async () => {
  const source = await setup(true);
  const command = commandSchema.parse({
    action: "createPost",
    ...fields,
    variants: source.variants,
    intent: "review",
    repeatDates: ["2035-02-01T12:00:00Z", "2035-03-01T12:00:00Z"],
  });
  await expect(applyWorkspaceCommand(editor, wid, command)).rejects.toMatchObject({ statusCode: 403 });
  await prisma.userFeature.create({ data: { userId: editor.id, feature: "BIGBANG" } });
  await applyWorkspaceCommand(editor, wid, command);
  const reviews = await prisma.teamReview.findMany({ where: { post: { workspaceId: wid } } });
  expect(reviews).toHaveLength(3);
  expect(reviews.every((r) => !r.outcome)).toBe(true);
  expect(await prisma.post.count({ where: { userId: admin.id } })).toBe(0);
  await prisma.userFeature.create({ data: { userId: admin.id, feature: "BIGBANG" } });
  const result = await applyWorkspaceCommand(admin, wid, commandSchema.parse({ ...command, intent: "schedule" }));
  expect(result).not.toHaveProperty("deliveryError");
  expect(await prisma.post.count({ where: { userId: admin.id, status: "scheduled" } })).toBe(3);
});

it("scopes team suggestions to the workspace and links to the team post", async () => {
  const source = await setup(true);
  await prisma.userFeature.create({ data: { userId: admin.id, feature: "BIGBANG" } });
  await applyWorkspaceCommand(admin, wid, { action: "approve", postId: source.id, revision: 1 });
  await prisma.post.updateMany({
    where: { userId: admin.id },
    data: { status: "published", publishedAt: new Date("2020-01-01") },
  });
  const session = jest.spyOn(authSession, "analyticsRequestSession").mockResolvedValue({ user: admin } as never);
  try {
    const result = await inspiration(new NextRequest("http://localhost/api/dashboard/inspiration?workspace=" + wid));
    expect(await result.json()).toEqual({ posts: [expect.objectContaining({ id: source.id })] });
    const personal = await inspiration(new NextRequest("http://localhost/api/dashboard/inspiration"));
    expect(await personal.json()).toEqual({ posts: [] });
  } finally {
    session.mockRestore();
  }
});

it("keeps a single personal preview private to the owner until shared and honors revocation", async () => {
  const post = await prisma.post.create({
    data: { userId: admin.id, message: "Personal", status: "draft", errorMessage: "private detail" },
  });
  const input = { postId: post.id };
  await expect(manageShares(admin.id, input)).rejects.toMatchObject({ statusCode: 404 });
  await prisma.userFeature.createMany({
    data: [admin, other].map((user) => ({ userId: user.id, feature: "BIGBANG" as const })),
  });
  await expect(manageShares(other.id, input)).rejects.toMatchObject({ statusCode: 404 });
  await expect(
    manageShares(admin.id, { ...input, recipient: { name: "Guest", permission: "comment" } }),
  ).rejects.toMatchObject({ statusCode: 403 });
  expect(await manageShares(admin.id, { ...input, listOnly: true })).toEqual([]);
  const [link] = await manageShares(admin.id, input);
  expect(await manageShares(admin.id, { ...input, listOnly: true })).toEqual([link]);
  expect(await manageShares(admin.id, input)).toEqual([link]);
  const preview = await readPreview(link.token);
  expect(preview.fallback?.message).toBe("Personal");
  expect(JSON.stringify(preview)).not.toContain("private detail");
  await expect(respond(link.token, { kind: "comment", body: "test" })).rejects.toThrow();
  await manageShares(admin.id, { ...input, revokeId: link.id });
  await expect(readPreview(link.token)).rejects.toThrow();
});

it("limits guest actions to delegated permissions and approves only the revision shown", async () => {
  const post = await setup(true);
  await prisma.userFeature.createMany({
    data: [
      { userId: admin.id, feature: "BIGBANG" },
      { userId: editor.id, feature: "BIGBANG" },
      { userId: editor.id, feature: "TEAM_WORKSPACES" },
    ],
  });
  const input = { workspaceId: wid, postId: post.id };
  const approval = { ...input, recipient: { name: "Pat", permission: "approve" } };
  await expect(manageShares(editor.id, approval)).rejects.toMatchObject({ statusCode: 403 });
  const [fixed] = await manageShares(editor.id, input);
  await expect(respond(fixed.token, { kind: "comment", body: "No" })).rejects.toMatchObject({ statusCode: 403 });
  const comments = await manageShares(editor.id, { ...input, recipient: { name: "Kim", permission: "comment" } });
  const commenter = comments.find((link) => link.name === "Kim")!;
  await respond(commenter.token, { kind: "comment", body: "Looks good" });
  await expect(respond(commenter.token, { kind: "approve", revision: post.revision })).rejects.toMatchObject({
    statusCode: 403,
  });
  const links = await manageShares(admin.id, approval);
  const guest = links.find((link) => link.name === "Pat")!;
  expect(await manageShares(editor.id, input)).not.toContainEqual(guest);
  const before = await readPreview(guest.token);
  expect(before.variants[0].message).toBe("Ready");
  await send(editor, { action: "submit", postId: post.id, revision: post.revision });
  await expect(respond(guest.token, { kind: "approve", revision: before.revision! })).rejects.toMatchObject({
    statusCode: 409,
  });
  const current = await readPreview(guest.token);
  await respond(guest.token, { kind: "approve", revision: current.revision! });
  expect((await readPreview(fixed.token)).approved).toBe(true);
  expect(await prisma.teamReview.findFirst({ where: { postId: post.id } })).toMatchObject({
    outcome: "approved",
    decidedBy: "guest:" + guest.id,
  });
  expect(await prisma.teamEvent.findMany({ where: { postId: post.id } })).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ actorName: "Kim (guest)", body: "Looks good" }),
      expect.objectContaining({ actorName: "Pat (guest)", kind: "approved" }),
    ]),
  );
  await prisma.userFeature.deleteMany({ where: { userId: admin.id, feature: "BIGBANG" } });
  await expect(readPreview(guest.token)).rejects.toMatchObject({ statusCode: 404 });
});

it("limits public workspace files to signed attachments and supports direct guest approval", async () => {
  await setup(true);
  await prisma.userFeature.create({ data: { userId: admin.id, feature: "BIGBANG" } });
  const account = await prisma.connectedAccount.findFirstOrThrow({ where: { workspaceId: wid } });
  const file = await prisma.teamFile.create({
    data: { workspaceId: wid, mime: "image/png", filename: "example.png", bytes: Buffer.from("test") },
  });
  await send(admin, {
    action: "createPost",
    ...fields,
    variants: [{ ...fields.variants[0], caption: "Photo", accountId: account.id, fileIds: [file.id] }],
  });
  const post = await prisma.teamPost.findFirstOrThrow({ where: { workspaceId: wid, title: "Photo" } });
  const [link] = await manageShares(admin.id, {
    postId: post.id,
    workspaceId: wid,
    recipient: { name: "Sam", permission: "approve" },
  });
  const preview = await readPreview(link.token);
  const params = new URL(preview.variants[0].media[0].url, "https://test.invalid").searchParams;
  expect((await sharedFile(params)).id).toBe(file.id);
  params.set("file", "another");
  await expect(sharedFile(params)).rejects.toThrow();
  await respond(link.token, { kind: "approve", revision: post.revision });
  expect((await readPreview(link.token)).approved).toBe(true);
});

it("serves a named link without a session and blocks forged actions and a removed creator", async () => {
  const post = await setup(true);
  await prisma.userFeature.createMany({
    data: [
      { userId: editor.id, feature: "BIGBANG" },
      { userId: editor.id, feature: "TEAM_WORKSPACES" },
    ],
  });
  const [link] = await manageShares(editor.id, {
    workspaceId: wid,
    postId: post.id,
    recipient: { name: "Lee", permission: "view" },
  });
  const request = (action?: unknown) =>
    previewRequest(
      new NextRequest("https://test.invalid/api/v1/public-preview", {
        method: "POST",
        body: JSON.stringify({ token: link.token, action, permission: "approve" }),
      }),
    );
  const response = await request();
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(await response.json()).toMatchObject({ name: "Lee", permission: "view" });
  expect((await request({ kind: "approve", revision: post.revision })).status).toBe(403);
  expect((await request({ kind: "comment", body: "  " })).status).toBe(400);
  await send(admin, { action: "remove", userId: editor.id });
  expect((await request()).status).toBe(404);
});

it("keeps an evergreen team schedule in the workspace and creates a fresh approved delivery", async () => {
  const source = await setup(true);
  await prisma.userFeature.create({ data: { userId: admin.id, feature: "BIGBANG" } });
  const repeatRule = { unit: "weeks", interval: 1, anchorDay: 1, count: null, timeZone: "UTC" };
  const cmd = commandSchema.parse({
    action: "createPost",
    ...fields,
    variants: source.variants,
    intent: "schedule",
    repeatRule,
  });
  await applyWorkspaceCommand(admin, wid, cmd);
  const first = await prisma.post.findFirstOrThrow({ where: { userId: admin.id } });
  expect(first.repeatRule).toEqual(repeatRule);
  await prisma.post.update({ where: { id: first.id }, data: { status: "published", publishedAt: new Date() } });
  await continueRepeats();
  const next = await prisma.post.findFirstOrThrow({
    where: { userId: admin.id, status: "scheduled" },
    include: { workspaceReview: { include: { post: true } } },
  });
  expect(next.workspaceReview?.post.workspaceId).toBe(wid);
  expect(next.workspaceReviewId).not.toBe(first.workspaceReviewId);
  expect(next.scheduledFor).toEqual(new Date("2035-01-08T12:00:00Z"));
  expect(next.repeatRule).toEqual(repeatRule);
});

it("requires a fresh approval on the next occurrence of an editor's evergreen series", async () => {
  const source = await setup(true);
  await prisma.userFeature.create({ data: { userId: editor.id, feature: "BIGBANG" } });
  await applyWorkspaceCommand(
    editor,
    wid,
    commandSchema.parse({
      action: "createPost",
      ...fields,
      variants: source.variants,
      intent: "review",
      repeatRule: { unit: "weeks", interval: 1, anchorDay: 1, count: null, timeZone: "UTC" },
    }),
  );
  const review = await prisma.teamReview.findFirstOrThrow({
    where: { post: { workspaceId: wid }, requestedBy: editor.id },
  });
  await applyWorkspaceCommand(admin, wid, {
    action: "decide",
    postId: review.postId,
    reviewId: review.id,
    outcome: "approved",
    body: "",
  });
  const delivery = await prisma.post.findFirstOrThrow({ where: { workspaceReviewId: review.id } });
  await prisma.post.update({
    where: { id: delivery.id },
    data: { status: "published", publishedAt: new Date() },
  });
  await continueRepeats();
  const next = await prisma.teamReview.findFirstOrThrow({
    where: { post: { workspaceId: wid }, id: { not: review.id } },
  });
  expect(next.requestedBy).toBe(editor.id);
  expect(next.outcome).toBeNull();
  expect(await prisma.post.count({ where: { workspaceReviewId: next.id } })).toBe(0);
});

it("schedules a repeating draft a guest approved and asks for a decision on the next occurrence", async () => {
  const source = await setup(true);
  await prisma.userFeature.create({ data: { userId: admin.id, feature: "BIGBANG" } });
  const repeatRule = { unit: "weeks", interval: 1, anchorDay: 1, count: null, timeZone: "UTC" };
  await send(admin, { action: "createPost", ...fields, variants: source.variants, repeatRule });
  const post = await prisma.teamPost.findFirstOrThrow({ where: { workspaceId: wid, id: { not: source.id } } });
  const [link] = await manageShares(admin.id, {
    postId: post.id,
    workspaceId: wid,
    recipient: { name: "Sam", permission: "approve" },
  });
  await respond(link.token, { kind: "approve", revision: post.revision });
  const delivery = await prisma.post.findFirstOrThrow({ where: { workspaceReview: { postId: post.id } } });
  expect(delivery).toMatchObject({ status: "scheduled", repeatRule });
  await prisma.post.update({ where: { id: delivery.id }, data: { status: "published", publishedAt: new Date() } });

  await continueRepeats();

  const next = await prisma.teamReview.findFirstOrThrow({
    where: { post: { workspaceId: wid }, postId: { not: post.id } },
    include: { post: true },
  });
  expect(next).toMatchObject({ requestedBy: admin.id, outcome: null, post: { repeatRule } });
  expect(next.post.plannedAt).toEqual(new Date("2035-01-08T12:00:00Z"));
  expect(await prisma.post.count({ where: { workspaceReviewId: next.id } })).toBe(0);
});

it("serializes concurrent acceptances for the last Creator seat and allows read-only guests", async () => {
  process.env.PRICING_V2_ENABLED = "true";
  try {
    await prisma.complimentaryAccess.update({ where: { userId: admin.id }, data: { planKey: "creator" } });
    wid = (await createWorkspace(admin, newTeam)).id;
    await expect(createWorkspace(admin, newTeam)).rejects.toThrow("workspaces");
    const invites = [];
    for (const user of [editor, viewer, other]) {
      await send(admin, {
        action: "invite",
        email: user.email,
        role: user === other ? "Viewer" : "Editor",
        approver: false,
      });
      invites.push(await prisma.teamInvite.findFirstOrThrow({ where: { workspaceId: wid, email: user.email } }));
    }
    const results = await Promise.allSettled([
      acceptInvite(editor, wid, invites[0].id),
      acceptInvite(viewer, wid, invites[1].id),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find((result) => result.status === "rejected")?.reason.message).toMatch(/seats/);
    await acceptInvite(other, wid, invites[2].id);
    await expect(send(admin, { action: "member", userId: other.id, role: "Viewer", approver: true })).rejects.toThrow(
      "seats",
    );
  } finally {
    delete process.env.PRICING_V2_ENABLED;
  }
});
