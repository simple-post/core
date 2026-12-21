jest.mock("@/lib/auth/auth", () => jest.requireActual("./support/mocks").authModule());
jest.mock("@/lib/oauth/credential-health", () => jest.requireActual("./support/mocks").credentialHealthModule());
// No outbound calls: fixture media is not inspected and provider account checks are skipped.
jest.mock("@simple-post/sdk", () => ({
  ...jest.requireActual("./support/mocks").sdkModule(),
  hydrateRemoteMediaSizesForAccounts: async () => [],
  validatePostReadiness: async () => [],
}));
jest.mock("next/server", () => jest.requireActual("./support/mocks").nextServerModule());

import { post as sdkPost } from "@simple-post/sdk";

import { prisma } from "@/lib/prisma";

import { DAY_MS, errorText, futureAt, removeUsers, sameMembers, waitPast } from "./support/harness";
import {
  OWNED_MEDIA_BASE,
  getWebPost,
  ownedMedia,
  scheduleEntries,
  setupParityUser,
  storedPostShape,
  webFormEditBody,
  type ScheduleEntry,
  type WebPost,
} from "./support/parity-posts";

type User = Awaited<ReturnType<typeof setupParityUser>>;
type McpPost = Record<string, unknown> & { id: string };

const users: string[] = [];

async function user(id: string, platforms: string[]) {
  users.push(id);
  await removeUsers([id]);
  return setupParityUser(id, platforms);
}

async function webCreate(u: User, body: Record<string, unknown>) {
  const { post } = await u.web.post<{ post: WebPost }>("/api/v1/posts", body);
  return post;
}

async function mcpCreate(u: User, args: Record<string, unknown>) {
  const { post } = await u.mcp.call<{ post: McpPost }>("create_post", args);
  return post;
}

async function webMessage(u: User, id: string) {
  const post = await getWebPost(u.web, id);
  return post.message;
}

async function webResponseStatus(u: User, method: string, id: string) {
  const { status } = await u.web.request(method, `/api/v1/posts/${id}`);
  return status;
}

async function inspect(u: User, postId: string) {
  const result = await u.mcp.call<{ posts: McpPost[] }>("inspect_posts", { postId });
  return result.posts[0];
}

async function schedule(u: User, at: string, timeZone = "Europe/Berlin") {
  return u.mcp.call<{ timeZone: string; days: { entries: ScheduleEntry[] }[] }>("get_schedule", {
    view: "week",
    date: at.slice(0, 10),
    timeZone,
  });
}

async function calendar(u: User, at: string) {
  const day = new Date(at).getTime();
  const from = new Date(day - DAY_MS).toISOString();
  const to = new Date(day + DAY_MS).toISOString();
  const { posts } = await u.web.get<{ posts: WebPost[] }>(`/api/v1/posts/calendar?from=${from}&to=${to}`);
  return posts;
}

const repeatRule = { unit: "weeks", interval: 1, count: null, timeZone: "Europe/Berlin", anchorDay: 1 };

// Media readiness checks need a storage configuration; nothing is uploaded.
const storageEnv = {
  S3_STORAGE_ACCESS_KEY_ID: "offline",
  S3_STORAGE_SECRET_ACCESS_KEY: "offline",
  S3_STORAGE_REGION: "us-east-1",
  S3_STORAGE_BUCKET: "offline",
  S3_STORAGE_BASE_URL: OWNED_MEDIA_BASE,
};
const previousStorageEnv = Object.fromEntries(Object.keys(storageEnv).map((key) => [key, process.env[key]]));

beforeAll(() => {
  Object.assign(process.env, storageEnv);
});
afterAll(async () => {
  for (const [key, value] of Object.entries(previousStorageEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await removeUsers(users);
  await prisma.$disconnect();
});
afterEach(() => {
  expect(sdkPost).not.toHaveBeenCalled();
});

describe("web create → MCP read", () => {
  let u: User;
  beforeAll(async () => {
    u = await user("pp-webread", ["x", "linkedin", "instagram"]);
  });

  it("shows a web draft with thread replies in inspect_posts and keeps it off get_schedule", async () => {
    const created = await webCreate(u, {
      message: "Draft root",
      accountIds: [u.accounts.x],
      postingMode: "draft",
      thread: [{ message: "Reply one" }, { message: "Reply two" }],
    });

    const post = await inspect(u, created.id);
    expect(post).toMatchObject({
      status: "draft",
      message: "Draft root",
      accountIds: [u.accounts.x],
      scheduledFor: null,
      thread: [{ message: "Reply one" }, { message: "Reply two" }],
      threadSegmentCount: 2,
    });
    const drafts = await u.mcp.call<{ posts: McpPost[] }>("inspect_posts", { status: "drafts" });
    expect(drafts.posts.map((item) => item.id)).toContain(created.id);
    expect(scheduleEntries(await schedule(u, futureAt(0)), created.id)).toEqual([]);
  });

  it.each([0, 90])(
    "shows a scheduled web post's category, first comment (delay %i min) and UTM in inspect_posts and get_schedule",
    async (delayMinutes) => {
      const at = futureAt(3, 9);
      const created = await webCreate(u, {
        message: "Launch day https://example.com",
        accountIds: [u.accounts.x, u.accounts.linkedin],
        postingMode: "schedule",
        scheduledFor: at,
        categoryId: u.categoryId,
        firstComment: { enabled: true, text: "More in the comments", delayMinutes },
        utm: { source: "newsletter", campaign: "launch" },
      });

      const post = await inspect(u, created.id);
      expect(post).toMatchObject({
        status: "scheduled",
        scheduledFor: at,
        categoryId: u.categoryId,
        category: { id: u.categoryId, name: "Launch" },
        firstCommentEnabled: true,
        firstCommentText: "More in the comments",
        firstCommentDelayMinutes: delayMinutes,
        utm: { source: "newsletter", campaign: "launch" },
      });
      expect(post).not.toHaveProperty("accountSchedules");
      const entries = scheduleEntries(await schedule(u, at), created.id);
      expect(entries).toEqual([
        expect.objectContaining({
          at,
          localTime: "10:00 AM",
          status: "scheduled",
          platforms: sameMembers(["x", "linkedin"]),
        }),
      ]);
    },
  );

  it("shows staggered web times in inspect_posts and as one get_schedule entry per time", async () => {
    const early = futureAt(4, 9);
    const late = futureAt(4, 11, 30);
    const created = await webCreate(u, {
      message: "Staggered",
      accountIds: [u.accounts.x, u.accounts.linkedin],
      postingMode: "schedule",
      accountSchedules: [
        { accountId: u.accounts.x, scheduledFor: early },
        { accountId: u.accounts.linkedin, scheduledFor: late },
      ],
    });

    expect(await inspect(u, created.id)).toMatchObject({
      scheduledFor: early,
      accountSchedules: [
        { accountId: u.accounts.x, platform: "x", scheduledFor: early },
        { accountId: u.accounts.linkedin, platform: "linkedin", scheduledFor: late },
      ],
    });
    const entries = scheduleEntries(await schedule(u, early), created.id);
    expect(entries.map(({ at, localTime, platforms }) => ({ at, localTime, platforms }))).toEqual([
      { at: early, localTime: "10:00 AM", platforms: ["x"] },
      { at: late, localTime: "12:30 PM", platforms: ["linkedin"] },
    ]);
  });

  it("shows a web Instagram Story placement and its video in inspect_posts", async () => {
    const video = ownedMedia(u.id, "video", "story.mp4");
    const created = await webCreate(u, {
      message: "",
      accountIds: [u.accounts.instagram],
      postingMode: "schedule",
      scheduledFor: futureAt(5),
      media: [video],
      accountOptions: { [u.accounts.instagram]: { placement: "story" } },
    });

    expect(await inspect(u, created.id)).toMatchObject({
      accountOptions: { [u.accounts.instagram]: { placement: "story" } },
      media: [{ type: "video", url: video.url }],
    });
  });

  it("shows a web LinkedIn PDF document in inspect_posts", async () => {
    const pdf = { ...ownedMedia(u.id, "document", "deck.pdf"), title: "Quarterly deck" };
    const created = await webCreate(u, {
      message: "Our deck",
      accountIds: [u.accounts.linkedin],
      postingMode: "schedule",
      scheduledFor: futureAt(5),
      media: [pdf],
    });

    expect(await inspect(u, created.id)).toMatchObject({
      media: [{ type: "document", url: pdf.url, title: "Quarterly deck" }],
      mediaCount: 1,
    });
  });
});

describe("MCP create → web read", () => {
  let u: User;
  beforeAll(async () => {
    u = await user("pp-mcpread", ["x", "linkedin"]);
  });

  it("shows an MCP post's schedule, category, first comment, UTM and thread in web GET, list and calendar", async () => {
    const at = futureAt(3, 14);
    const created = await mcpCreate(u, {
      message: "From chat https://example.com",
      accountIds: [u.accounts.x, u.accounts.linkedin],
      postingMode: "schedule",
      scheduledFor: at,
      categoryId: u.categoryId,
      firstComment: { enabled: true, text: "Link below", delayMinutes: 15 },
      utm: { source: "chat" },
      thread: [{ message: "Follow-up" }],
    });

    const expected = {
      id: created.id,
      status: "scheduled",
      message: "From chat https://example.com",
      accountIds: sameMembers([u.accounts.x, u.accounts.linkedin]),
      scheduledFor: at,
      categoryId: u.categoryId,
      firstCommentEnabled: true,
      firstCommentText: "Link below",
      firstCommentDelayMinutes: 15,
      utm: { source: "chat" },
      thread: [{ message: "Follow-up" }],
    };
    expect(await getWebPost(u.web, created.id)).toMatchObject(expected);
    const list = await u.web.get<{ posts: WebPost[] }>("/api/v1/posts?type=scheduled");
    expect(list.posts.find((post) => post.id === created.id)).toMatchObject(expected);
    const calendarPosts = await calendar(u, at);
    expect(calendarPosts.find((post) => post.id === created.id)).toMatchObject(expected);
  });

  it("shows MCP staggered times in web GET and the calendar", async () => {
    const early = futureAt(4, 8);
    const late = futureAt(4, 16);
    const created = await mcpCreate(u, {
      message: "Staggered from chat",
      accountIds: [u.accounts.x, u.accounts.linkedin],
      postingMode: "schedule",
      accountSchedules: [
        { accountId: u.accounts.x, scheduledFor: early },
        { accountId: u.accounts.linkedin, scheduledFor: late },
      ],
    });

    const expected = {
      scheduledFor: early,
      accountSchedules: [
        { accountId: u.accounts.x, scheduledFor: early },
        { accountId: u.accounts.linkedin, scheduledFor: late },
      ],
    };
    expect(await getWebPost(u.web, created.id)).toMatchObject(expected);
    const calendarPosts = await calendar(u, early);
    expect(calendarPosts.find((post) => post.id === created.id)).toMatchObject(expected);
  });

  it("lists an MCP draft under web drafts and keeps it off the calendar", async () => {
    const created = await mcpCreate(u, { message: "Chat draft", accountIds: [u.accounts.x], postingMode: "draft" });

    const drafts = await u.web.get<{ posts: WebPost[] }>("/api/v1/posts?type=drafts");
    expect(drafts.posts.find((post) => post.id === created.id)).toMatchObject({
      status: "draft",
      scheduledFor: null,
    });
    const calendarPosts = await calendar(u, futureAt(0));
    expect(calendarPosts.map((post) => post.id)).not.toContain(created.id);
  });
});

describe("same input through both create paths", () => {
  let u: User;
  beforeAll(async () => {
    u = await user("pp-compare", ["x", "linkedin", "tiktok"]);
  });

  it.each([
    ["one time", () => ({ scheduledFor: futureAt(3, 12) })],
    [
      "staggered times",
      (u: User) => ({
        accountSchedules: [
          { accountId: u.accounts.x, scheduledFor: futureAt(3, 12) },
          { accountId: u.accounts.linkedin, scheduledFor: futureAt(3, 15) },
        ],
      }),
    ],
  ])("stores the same row for an explicit scheduled post with %s", async (_label, timing) => {
    const input = {
      message: "Same input https://example.com",
      accountIds: [u.accounts.x, u.accounts.linkedin],
      postingMode: "schedule",
      ...timing(u),
      categoryId: u.categoryId,
      firstComment: { enabled: true, text: "First!", delayMinutes: 5 },
      utm: { source: "parity", medium: "social" },
      thread: [{ message: "Second segment" }],
    };
    const fromWeb = await webCreate(u, input);
    const fromMcp = await mcpCreate(u, input);

    expect(await storedPostShape(fromMcp.id)).toEqual(await storedPostShape(fromWeb.id));
  });

  // CURRENT BEHAVIOR (decision pending): should create_post default to "schedule" like the web API? Over MCP an omitted postingMode publishes immediately and ignores scheduledFor, so it is not called here.
  it("defaults an omitted postingMode to schedule on the web and to now over MCP", async () => {
    const at = futureAt(3, 7);
    const fromWeb = await webCreate(u, { message: "No mode", accountIds: [u.accounts.x], scheduledFor: at });
    expect(fromWeb).toMatchObject({ status: "scheduled", scheduledFor: at });

    const tools = await u.mcp.listTools();
    const createPost = tools.find((tool) => tool.name === "create_post");
    const properties = createPost?.inputSchema.properties as Record<string, { default?: unknown }>;
    expect(properties.postingMode.default).toBe("now");
  });

  // CURRENT BEHAVIOR (decision pending): should the web API also default TikTok privacy and photo music, or should MCP leave them unset like the web composer?
  it("adds TikTok privacy and music defaults only on the MCP create path", async () => {
    const input = {
      message: "TikTok photo",
      accountIds: [u.accounts.tiktok],
      postingMode: "draft",
      media: [ownedMedia(u.id, "image", "photo.jpg")],
    };
    const webPost = await webCreate(u, input);
    const mcpPost = await mcpCreate(u, input);
    const fromWeb = await storedPostShape(webPost.id);
    const fromMcp = await storedPostShape(mcpPost.id);

    expect(fromWeb.accountOptions).toBeNull();
    expect(fromMcp.accountOptions).toEqual({
      [u.accounts.tiktok]: { privacyLevel: "PUBLIC_TO_EVERYONE", autoAddMusic: true },
    });
    expect({ ...fromMcp, accountOptions: null }).toEqual(fromWeb);
  });
});

describe("updates keep the other client's fields", () => {
  let u: User;
  beforeAll(async () => {
    u = await user("pp-update", ["x", "linkedin", "tiktok"]);
  });

  it("keeps web-set repeat, repost, staggered times, category, first comment and UTM after a message-only MCP update", async () => {
    const created = await webCreate(u, {
      message: "Web original https://example.com",
      accountIds: [u.accounts.x, u.accounts.linkedin],
      postingMode: "schedule",
      accountSchedules: [
        { accountId: u.accounts.x, scheduledFor: futureAt(6, 9) },
        { accountId: u.accounts.linkedin, scheduledFor: futureAt(6, 13) },
      ],
      repeatRule,
      repost: { enabled: true, delayHours: 6 },
      categoryId: u.categoryId,
      firstComment: { enabled: true, text: "Details inside", delayMinutes: 30 },
      utm: { source: "web", campaign: "spring" },
    });
    const before = await storedPostShape(created.id);

    await u.mcp.call("update_scheduled_post", { postId: created.id, message: "Edited in chat https://example.com" });

    const after = await storedPostShape(created.id);
    expect(after).toEqual({ ...before, message: "Edited in chat https://example.com" });
    expect(after).toMatchObject({ repeatRule, repostEnabled: true, repostDelayHours: 6, categoryId: u.categoryId });
  });

  it("keeps MCP-set first comment, UTM and category after a message-only web form save", async () => {
    const created = await mcpCreate(u, {
      message: "Chat original https://example.com",
      accountIds: [u.accounts.x],
      postingMode: "schedule",
      scheduledFor: futureAt(6, 10),
      categoryId: u.categoryId,
      firstComment: { enabled: true, text: "From chat", delayMinutes: 0 },
      utm: { source: "chat", content: "a" },
    });
    const before = await storedPostShape(created.id);

    const loaded = await getWebPost(u.web, created.id);
    await waitPast(loaded.updatedAt);
    await u.web.patch(`/api/v1/posts/${created.id}`, webFormEditBody(loaded, { message: "Edited on the web" }));

    const after = await storedPostShape(created.id);
    expect(after).toEqual({ ...before, message: "Edited on the web" });
    expect(after).toMatchObject({
      categoryId: u.categoryId,
      firstCommentText: "From chat",
      linkUtm: { source: "chat", content: "a" },
    });
  });

  // CURRENT BEHAVIOR (decision pending): PATCH replaces the whole post, so a REST client that omits message clears the text (lib/validations/posts.ts:75). Should omitted fields be kept, as update_scheduled_post does?
  it("clears the text when a REST PATCH omits message", async () => {
    const created = await mcpCreate(u, {
      message: "Keep me",
      accountIds: [u.accounts.x],
      postingMode: "draft",
    });

    await u.web.patch(`/api/v1/posts/${created.id}`, { accountIds: [u.accounts.x] });

    expect(await webMessage(u, created.id)).toBe("");
  });

  // CURRENT BEHAVIOR (decision pending): a message-only MCP edit fills TikTok privacy on a post where the web user left it unset. Should MCP defaults apply only to posts it creates?
  it("adds TikTok privacy to a web-created post when MCP changes only the message", async () => {
    const created = await webCreate(u, {
      message: "TikTok draft",
      accountIds: [u.accounts.tiktok],
      postingMode: "draft",
    });
    const before = await storedPostShape(created.id);
    expect(before.accountOptions).toBeNull();

    await u.mcp.call("update_scheduled_post", { postId: created.id, message: "TikTok draft, edited" });

    const after = await storedPostShape(created.id);
    expect(after.accountOptions).toEqual({
      [u.accounts.tiktok]: { privacyLevel: "PUBLIC_TO_EVERYONE" },
    });
  });
});

describe("delete and discard", () => {
  let u: User;
  beforeAll(async () => {
    u = await user("pp-delete", ["x"]);
  });

  it("removes a web-deleted post from inspect_posts and get_schedule", async () => {
    const at = futureAt(3, 9);
    const created = await webCreate(u, { message: "Delete me", accountIds: [u.accounts.x], scheduledFor: at });
    expect(scheduleEntries(await schedule(u, at), created.id)).toHaveLength(1);

    await u.web.delete(`/api/v1/posts/${created.id}`);

    const inspected = await u.mcp.raw("inspect_posts", { postId: created.id });
    expect(inspected.isError).toBe(true);
    expect(errorText(inspected)).toContain("Couldn't find that post");
    const all = await u.mcp.call<{ posts: McpPost[] }>("inspect_posts", { status: "all" });
    expect(all.posts.map((post) => post.id)).not.toContain(created.id);
    expect(scheduleEntries(await schedule(u, at), created.id)).toEqual([]);
  });

  it("returns 404 on the web and drops the post from list and calendar after MCP discard", async () => {
    const at = futureAt(3, 11);
    const created = await mcpCreate(u, {
      message: "Discard me",
      accountIds: [u.accounts.x],
      postingMode: "schedule",
      scheduledFor: at,
    });

    await u.mcp.call("discard_scheduled_post", { postId: created.id });

    expect(await webResponseStatus(u, "GET", created.id)).toBe(404);
    const list = await u.web.get<{ posts: WebPost[] }>("/api/v1/posts");
    expect(list.posts.map((post) => post.id)).not.toContain(created.id);
    const calendarPosts = await calendar(u, at);
    expect(calendarPosts.map((post) => post.id)).not.toContain(created.id);
  });

  // The web can delete any record that is not publishing; MCP only drafts and upcoming scheduled posts.
  it.each([
    ["draft", 200, true, "draft", null],
    ["upcoming scheduled", 200, true, "scheduled", 2 * DAY_MS],
    ["past-due scheduled", 200, false, "scheduled", -60_000],
    ["pending", 409, false, "pending", -60_000],
    ["published", 200, false, "published", -DAY_MS],
    ["failed", 200, false, "failed", -DAY_MS],
  ] as const)(
    "answers web DELETE of a %s post with %i; MCP discard allowed: %s",
    async (label, webStatus, mcpAllowed, status, offset) => {
      const fixture = (suffix: string) =>
        prisma.post.create({
          data: {
            id: `pp-delete-${label.replace(" ", "-")}-${suffix}`,
            userId: u.id,
            message: `${status} fixture`,
            status,
            scheduledFor: offset === null ? null : new Date(Date.now() + offset),
            accounts: { connect: { id: u.accounts.x } },
          },
        });
      const forWeb = await fixture("web");
      const forMcp = await fixture("mcp");

      expect(await webResponseStatus(u, "DELETE", forWeb.id)).toBe(webStatus);
      expect(await prisma.post.count({ where: { id: forWeb.id } })).toBe(webStatus === 200 ? 0 : 1);
      const discarded = await u.mcp.raw("discard_scheduled_post", { postId: forMcp.id });
      expect(Boolean(discarded.isError)).toBe(!mcpAllowed);
      expect(await prisma.post.count({ where: { id: forMcp.id } })).toBe(mcpAllowed ? 0 : 1);
    },
  );
});

describe("recurring posts", () => {
  let u: User;
  beforeAll(async () => {
    u = await user("pp-repeat", ["x"]);
  });

  it("keeps a web repeat rule through MCP reads and MCP edits of message and time", async () => {
    const at = futureAt(3, 9);
    const created = await webCreate(u, {
      message: "Weekly tip",
      accountIds: [u.accounts.x],
      scheduledFor: at,
      repeatRule,
    });

    // CURRENT BEHAVIOR (decision pending): inspect_posts and get_schedule do not say a post repeats. Should MCP expose repeatRule?
    expect(await inspect(u, created.id)).not.toHaveProperty("repeatRule");
    expect(scheduleEntries(await schedule(u, at), created.id)).toHaveLength(1);

    const moved = futureAt(4, 9);
    await u.mcp.call("update_scheduled_post", {
      postId: created.id,
      message: "Weekly tip, edited",
      scheduledFor: moved,
    });

    expect(await getWebPost(u.web, created.id)).toMatchObject({
      message: "Weekly tip, edited",
      scheduledFor: moved,
      repeatRule,
    });
  });

  // CURRENT BEHAVIOR (decision pending): moving a recurring post to draft keeps its rule over MCP but drops it from the web form (lib/posting/update-post.ts:413). Which one is intended?
  it("keeps the repeat rule when MCP moves a post to draft, unlike a web form draft save", async () => {
    const viaMcp = await webCreate(u, {
      message: "Repeat A",
      accountIds: [u.accounts.x],
      scheduledFor: futureAt(3),
      repeatRule,
    });
    const viaWeb = await webCreate(u, {
      message: "Repeat B",
      accountIds: [u.accounts.x],
      scheduledFor: futureAt(3),
      repeatRule,
    });

    await u.mcp.call("update_scheduled_post", { postId: viaMcp.id, postingMode: "draft" });
    const loaded = await getWebPost(u.web, viaWeb.id);
    await u.web.patch(`/api/v1/posts/${viaWeb.id}`, webFormEditBody({ ...loaded, status: "draft" }));

    expect(await getWebPost(u.web, viaMcp.id)).toMatchObject({ status: "draft", repeatRule });
    expect(await getWebPost(u.web, viaWeb.id)).toMatchObject({ status: "draft" });
    expect(await getWebPost(u.web, viaWeb.id)).not.toHaveProperty("repeatRule");
  });

  it("shows each date of a finite web repeat series as its own scheduled MCP post", async () => {
    const first = futureAt(2, 6);
    const dates = [futureAt(9, 6), futureAt(16, 6)];
    await webCreate(u, { message: "Series", accountIds: [u.accounts.x], scheduledFor: first, repeatDates: dates });

    const scheduled = await u.mcp.call<{ posts: McpPost[] }>("inspect_posts", { status: "scheduled", limit: 50 });
    const series = scheduled.posts.filter((post) => post.message === "Series");
    expect(series.map((post) => post.scheduledFor).sort()).toEqual([first, ...dates]);
  });
});

describe("concurrent edits", () => {
  let u: User;
  beforeAll(async () => {
    u = await user("pp-conflict", ["x"]);
  });

  async function scheduledPost(message: string) {
    return mcpCreate(u, { message, accountIds: [u.accounts.x], postingMode: "schedule", scheduledFor: futureAt(3) });
  }

  // KNOWN BUG: the web edit form sends no expectedUpdatedAt, so a stale save silently overwrites an MCP edit (components/post-form.tsx:426, hooks/use-mutations.ts:265)
  it.failing("rejects a web form save loaded before an MCP update instead of overwriting it", async () => {
    const created = await scheduledPost("Before");
    const loaded = await getWebPost(u.web, created.id);
    await waitPast(loaded.updatedAt);
    await u.mcp.call("update_scheduled_post", {
      postId: created.id,
      firstComment: { enabled: true, text: "Added in chat", delayMinutes: 0 },
    });

    const saved = await u.web.request(
      "PATCH",
      `/api/v1/posts/${created.id}`,
      webFormEditBody(loaded, { message: "After" }),
    );

    expect(saved.status).toBe(409);
    expect(await getWebPost(u.web, created.id)).toMatchObject({ message: "Before", firstCommentText: "Added in chat" });
  });

  it("rejects a web PATCH with a stale expectedUpdatedAt and keeps the MCP change", async () => {
    const created = await scheduledPost("Before");
    const loaded = await getWebPost(u.web, created.id);
    await waitPast(loaded.updatedAt);
    await u.mcp.call("update_scheduled_post", { postId: created.id, message: "Chat edit" });

    const saved = await u.web.request("PATCH", `/api/v1/posts/${created.id}`, {
      ...webFormEditBody(loaded, { message: "Web edit" }),
      expectedUpdatedAt: loaded.updatedAt,
    });

    expect(saved.status).toBe(409);
    expect(await webMessage(u, created.id)).toBe("Chat edit");
  });

  it("rejects an MCP update with a stale expectedUpdatedAt and keeps the web change", async () => {
    const created = await scheduledPost("Before");
    const loaded = await getWebPost(u.web, created.id);
    await waitPast(loaded.updatedAt);
    await u.web.patch(`/api/v1/posts/${created.id}`, webFormEditBody(loaded, { message: "Web edit" }));

    const updated = await u.mcp.raw("update_scheduled_post", {
      postId: created.id,
      message: "Chat edit",
      expectedUpdatedAt: loaded.updatedAt,
    });

    expect(updated.isError).toBe(true);
    expect(errorText(updated)).toContain("This post changed");
    expect(await webMessage(u, created.id)).toBe("Web edit");
  });

  it("rejects an MCP discard with a stale expectedUpdatedAt after a web edit", async () => {
    const created = await scheduledPost("Before");
    const loaded = await getWebPost(u.web, created.id);
    await waitPast(loaded.updatedAt);
    await u.web.patch(`/api/v1/posts/${created.id}`, webFormEditBody(loaded, { message: "Web edit" }));

    const discarded = await u.mcp.raw("discard_scheduled_post", {
      postId: created.id,
      expectedUpdatedAt: loaded.updatedAt,
    });

    expect(discarded.isError).toBe(true);
    expect(await webMessage(u, created.id)).toBe("Web edit");
  });
});
