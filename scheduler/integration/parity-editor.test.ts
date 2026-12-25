jest.mock("@/lib/auth/auth", () => jest.requireActual("./support/mocks").authModule());
jest.mock("@/lib/oauth/credential-health", () => jest.requireActual("./support/mocks").credentialHealthModule());
jest.mock("@simple-post/sdk", () => jest.requireActual("./support/mocks").sdkModule());
jest.mock("next/server", () => jest.requireActual("./support/mocks").nextServerModule());

import { post as sdkPost } from "@simple-post/sdk";

import { prisma } from "@/lib/prisma";

import { DAY_MS, errorText, futureAt, removeUsers, waitPast } from "./support/harness";
import { getWebPost, setupParityUser, storedPostShape, webFormEditBody, type WebPost } from "./support/parity-posts";

type Editor = {
  sessionId: string;
  postId: string | null;
  revision: number;
  status?: string;
  scheduledFor?: string | null;
  remotelyChanged?: boolean;
  content: Record<string, unknown> & { message: string };
};

const userId = "pp-editor";
const repeatRule = { unit: "weeks", interval: 1, count: null, timeZone: "Europe/Berlin", anchorDay: 1 };
let u: Awaited<ReturnType<typeof setupParityUser>>;

beforeAll(async () => {
  await removeUsers([userId]);
  u = await setupParityUser(userId, ["x", "linkedin"], ["BIGBANG", "PLUGIN_EXTENSIONS"]);
});
afterAll(async () => {
  await removeUsers([userId]);
  await prisma.$disconnect();
});
afterEach(() => {
  expect(sdkPost).not.toHaveBeenCalled();
});

/** A web post with every advanced setting. */
async function richWebPost(day: number, early = futureAt(day, 9)) {
  const late = futureAt(day, 11);
  const { post } = await u.web.post<{ post: WebPost }>("/api/v1/posts", {
    message: "Web text https://example.com",
    accountIds: [u.accounts.x, u.accounts.linkedin],
    postingMode: "schedule",
    accountSchedules: [
      { accountId: u.accounts.x, scheduledFor: early },
      { accountId: u.accounts.linkedin, scheduledFor: late },
    ],
    repeatRule,
    categoryId: u.categoryId,
    firstComment: { enabled: true, text: "Read more below", delayMinutes: 20 },
    utm: { source: "web", campaign: "editor" },
  });
  return { post, early, late };
}

/** Opens a working copy of the post, replaces its message and returns the new revision. */
async function editMessage(postId: string | undefined, message: string, content: Record<string, unknown> = {}) {
  const started = await u.mcp.call<Editor>("start_post_editor_session", postId ? { postId } : {});
  const updated = await u.mcp.call<Editor>("update_post_editor_session", {
    sessionId: started.sessionId,
    expectedRevision: started.revision,
    content: { ...started.content, ...content, message },
  });
  return { started, updated };
}

describe("committing a web post from the MCP editor", () => {
  it("keeps category, first comment, UTM and repeat rule when scheduling a message edit", async () => {
    const { post } = await richWebPost(3);
    const before = await storedPostShape(post.id);
    const { started, updated } = await editMessage(post.id, "Editor text https://example.com");

    await u.mcp.call("commit_post_editor_session", {
      sessionId: updated.sessionId,
      expectedRevision: updated.revision,
      mode: "schedule",
      scheduledFor: started.scheduledFor,
    });

    expect(await storedPostShape(post.id)).toMatchObject({
      message: "Editor text https://example.com",
      status: "scheduled",
      categoryId: before.categoryId,
      repeatRule: before.repeatRule,
      linkUtm: before.linkUtm,
      firstCommentEnabled: true,
      firstCommentText: "Read more below",
      firstCommentDelayMinutes: 20,
    });
  });

  it("keeps per-account times when scheduling a message edit at the time the editor shows", async () => {
    const { post, early, late } = await richWebPost(4);
    const { started, updated } = await editMessage(post.id, "Editor text");
    expect(started.scheduledFor).toBe(early);

    await u.mcp.call("commit_post_editor_session", {
      sessionId: updated.sessionId,
      expectedRevision: updated.revision,
      mode: "schedule",
      scheduledFor: started.scheduledFor,
    });

    const saved = await getWebPost(u.web, post.id);
    expect(saved.accountSchedules).toEqual([
      { accountId: u.accounts.x, scheduledFor: early },
      { accountId: u.accounts.linkedin, scheduledFor: late },
    ]);
  });

  it("preserves seconds when the widget echoes the original local minute", async () => {
    const early = futureAt(8, 9).replace(":00.000Z", ":25.000Z");
    const { post, late } = await richWebPost(8, early);
    const { updated } = await editMessage(post.id, "Local time edit");
    await u.mcp.call("commit_post_editor_session", {
      sessionId: updated.sessionId,
      expectedRevision: updated.revision,
      mode: "schedule",
      scheduledLocal: early.slice(0, 16),
      timeZone: "UTC",
    });
    const saved = await getWebPost(u.web, post.id);
    expect(saved.accountSchedules?.map((row) => row.scheduledFor)).toEqual([early, late]);
  });

  it("shows and saves the settings the web composer has", async () => {
    const { post, early, late } = await richWebPost(9);
    const started = await u.mcp.call<Editor>("start_post_editor_session", { postId: post.id });
    expect(started.content).toMatchObject({
      utm: { source: "web", campaign: "editor" },
      firstComment: { enabled: true, text: "Read more below", delayMinutes: 20 },
      categoryId: u.categoryId,
      repeat: { unit: "weeks", interval: 1, count: null },
      platformTimes: { x: early.slice(0, 16), linkedin: late.slice(0, 16) },
    });

    const moved = futureAt(9, 14);
    const { updated } = await editMessage(post.id, "All settings", {
      utm: null,
      firstComment: { enabled: true, text: "Changed", delayMinutes: 0 },
      categoryId: null,
      repeat: null,
      platformTimes: { x: early.slice(0, 16), linkedin: moved.slice(0, 16) },
    });
    const { editor } = await u.mcp.call<{ editor: Editor }>("commit_post_editor_session", {
      sessionId: updated.sessionId,
      expectedRevision: updated.revision,
      mode: "schedule",
      scheduledLocal: early.slice(0, 16),
      timeZone: "UTC",
    });
    expect(editor.content.platformTimes).toMatchObject({ linkedin: moved.slice(0, 16) });
    expect(await storedPostShape(post.id)).toMatchObject({
      categoryId: null,
      repeatRule: null,
      linkUtm: null,
      firstCommentText: "Changed",
      firstCommentDelayMinutes: 0,
    });
    const saved = await getWebPost(u.web, post.id);
    expect(saved.accountSchedules).toEqual([
      { accountId: u.accounts.x, scheduledFor: early },
      { accountId: u.accounts.linkedin, scheduledFor: moved },
    ]);
  });

  it("uses a new shared time when the editor explicitly changes the schedule", async () => {
    const { post } = await richWebPost(6);
    const { updated } = await editMessage(post.id, "Rescheduled");
    const scheduledFor = futureAt(7, 12);
    await u.mcp.call("commit_post_editor_session", {
      sessionId: updated.sessionId,
      expectedRevision: updated.revision,
      mode: "schedule",
      scheduledFor,
    });
    const saved = await getWebPost(u.web, post.id);
    expect(saved.scheduledFor).toBe(scheduledFor);
    expect(saved.accountSchedules ?? []).toEqual([]);
  });

  // CURRENT BEHAVIOR (decision pending): a draft commit drops the repeat rule (lib/posting/update-post.ts:413), as the web form does, while update_scheduled_post keeps it. Which is intended?
  it("drops only the repeat rule when saving the edit as a draft", async () => {
    const { post } = await richWebPost(5);
    const before = await storedPostShape(post.id);
    const { updated } = await editMessage(post.id, "Editor draft");

    await u.mcp.call("commit_post_editor_session", {
      sessionId: updated.sessionId,
      expectedRevision: updated.revision,
      mode: "draft",
    });

    const after = await storedPostShape(post.id);
    expect(after).toMatchObject({
      status: "draft",
      scheduledFor: null,
      repeatRule: null,
      categoryId: before.categoryId,
      linkUtm: before.linkUtm,
      firstCommentText: "Read more below",
      accountSchedules: before.accountSchedules,
    });
  });
});

describe("web edit during an editor session", () => {
  it("reports remotelyChanged and refuses to commit over the web edit", async () => {
    const { post } = await u.web.post<{ post: WebPost }>("/api/v1/posts", {
      message: "Original",
      accountIds: [u.accounts.x],
      scheduledFor: futureAt(3, 15),
    });
    const { started, updated } = await editMessage(post.id, "Editor text");
    expect(updated.remotelyChanged).toBe(false);

    const loaded = await getWebPost(u.web, post.id);
    await waitPast(loaded.updatedAt);
    await u.web.patch(`/api/v1/posts/${post.id}`, webFormEditBody(loaded, { message: "Web text" }));

    const read = await u.mcp.call<Editor>("read_post_editor_session", { sessionId: started.sessionId });
    expect(read).toMatchObject({ remotelyChanged: true, content: { message: "Editor text" } });
    const committed = await u.mcp.raw("commit_post_editor_session", {
      sessionId: read.sessionId,
      expectedRevision: read.revision,
      mode: "schedule",
      scheduledFor: futureAt(3, 15),
    });
    expect(committed.isError).toBe(true);
    expect(errorText(committed)).toContain("The saved post changed");
    const saved = await getWebPost(u.web, post.id);
    expect(saved.message).toBe("Web text");
    const after = await u.mcp.call<Editor>("read_post_editor_session", { sessionId: started.sessionId });
    expect(after).toMatchObject({ revision: read.revision, content: { message: "Editor text" } });
  });
});

describe("new post from the editor", () => {
  const content = (accounts: Record<string, string>) => ({
    accountIds: [accounts.x, accounts.linkedin],
    thread: [{ message: "Second part" }],
    accountOverrides: { [accounts.linkedin]: { message: "LinkedIn wording" } },
  });

  it("saves a draft that web GET and inspect_posts show with the editor's content", async () => {
    const { updated } = await editMessage(undefined, "Fresh from the editor", content(u.accounts));
    expect(updated.postId).toBeNull();

    const committed = await u.mcp.call<{ editor: Editor }>("commit_post_editor_session", {
      sessionId: updated.sessionId,
      expectedRevision: updated.revision,
      mode: "draft",
    });

    const postId = committed.editor.postId!;
    const expected = {
      status: "draft",
      scheduledFor: null,
      message: "Fresh from the editor",
      accountIds: [u.accounts.x, u.accounts.linkedin],
      thread: [{ message: "Second part" }],
      accountOverrides: { [u.accounts.linkedin]: { message: "LinkedIn wording" } },
      repostEnabled: (updated.content.repost as { enabled: boolean }).enabled,
    };
    expect(await getWebPost(u.web, postId)).toMatchObject(expected);
    const { posts } = await u.mcp.call<{ posts: Record<string, unknown>[] }>("inspect_posts", { postId });
    expect(posts[0]).toMatchObject(expected);
  });

  it("schedules a new post that web GET, list and calendar show at the chosen time", async () => {
    const at = futureAt(4, 13);
    const { updated } = await editMessage(undefined, "Scheduled from the editor", content(u.accounts));

    const committed = await u.mcp.call<{ editor: Editor }>("commit_post_editor_session", {
      sessionId: updated.sessionId,
      expectedRevision: updated.revision,
      mode: "schedule",
      scheduledFor: at,
    });

    const postId = committed.editor.postId!;
    expect(await getWebPost(u.web, postId)).toMatchObject({
      status: "scheduled",
      scheduledFor: at,
      message: "Scheduled from the editor",
    });
    const list = await u.web.get<{ posts: WebPost[] }>("/api/v1/posts?type=scheduled");
    expect(list.posts.map((post) => post.id)).toContain(postId);
    const from = new Date(new Date(at).getTime() - DAY_MS).toISOString();
    const to = new Date(new Date(at).getTime() + DAY_MS).toISOString();
    const calendar = await u.web.get<{ posts: WebPost[] }>(`/api/v1/posts/calendar?from=${from}&to=${to}`);
    expect(calendar.posts.map((post) => post.id)).toContain(postId);
  });
});
