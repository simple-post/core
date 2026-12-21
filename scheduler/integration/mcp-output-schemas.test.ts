jest.mock("@/lib/auth/auth", () => jest.requireActual("./support/mocks").authModule());
jest.mock("@/lib/oauth/credential-health", () => jest.requireActual("./support/mocks").credentialHealthModule());
jest.mock("@simple-post/sdk", () => jest.requireActual("./support/mocks").sdkModule());
jest.mock("next/server", () => jest.requireActual("./support/mocks").nextServerModule());

import { likeSocialItem, listSocialPostComments, replyToSocialComment } from "@simple-post/sdk";

import { prisma } from "@/lib/prisma";

import {
  ALL_FEATURES,
  blockNetwork,
  createTeamWorkspace,
  listToolsOrStatus,
  rawToolCall,
  resultText,
  strictSchemaErrors,
  type ListedTool,
} from "./support/access-matrix";
import { connectAccount, createUser, DAY_MS, futureAt, mintMcpToken, removeUsers, setFileEnv } from "./support/harness";

setFileEnv({ GLOBAL_FEATURES: undefined });

const USER = "am-s-user";
const MATE = "am-s-mate";
const X = "am-s-x";
const THREADS = "am-s-threads";
const GONE = "am-s-gone";
const WORKSPACE = "am-s-ws";
const PUBLISHED = "am-s-published";
const DRAFT = "am-s-draft";
const DISCARD = "am-s-discard";
const ITEM = "am-s-item";

/** Tools with an output schema that cannot run without unmockable external I/O. */
const SKIPPED: Record<string, string> = {
  get_tiktok_creator_info: "Reads creator info from the TikTok API for a live TikTok connection",
  upload_media: "Downloads the file through the SDK's DNS-pinned downloader and stores it",
  reply_to_post: "Publishes a reply to Threads",
};

let token: string;
let tools: ListedTool[];
const ids: Record<string, string> = {};

beforeAll(async () => {
  blockNetwork();
  await removeUsers([USER, MATE]);
  await createUser(USER, { features: ALL_FEATURES });
  await createUser(MATE, { features: ["TEAM_WORKSPACES"] });
  await createTeamWorkspace(WORKSPACE, USER, MATE);
  await connectAccount(USER, X, "x", { username: "schemas" });
  await connectAccount(USER, THREADS, "threads", { username: "schemas" });
  await connectAccount(USER, GONE, "linkedin", { username: "gone" });
  await prisma.postingSlot.create({ data: { userId: USER, time: "09:00", weekdays: [0, 1, 2, 3, 4, 5, 6] } });

  // A post published to X and to an account that is disconnected afterwards.
  const publishedAt = new Date(Date.now() - 2 * DAY_MS);
  const result = (accountId: string, postId: string) => ({
    accountId,
    postId,
    success: true,
    completedAt: publishedAt.toISOString(),
  });
  await prisma.post.create({
    data: {
      id: PUBLISHED,
      userId: USER,
      status: "published",
      message: "Published fixture",
      publishedAt,
      accounts: { connect: [{ id: X }, { id: THREADS }, { id: GONE }] },
      accountResults: { [X]: result(X, "100"), [THREADS]: result(THREADS, "200"), [GONE]: result(GONE, "300") },
    },
  });
  await prisma.postAnalytics.create({
    data: {
      userId: USER,
      postId: PUBLISHED,
      accountId: X,
      platform: "x",
      sourcePostId: "100",
      platformPostId: "100",
      publishedAt,
      status: "ok",
      views: 120,
      likes: 7,
      comments: 2,
      shares: 1,
      engagements: 10,
      fetchedAt: new Date(),
      snapshots: { create: { userId: USER, views: 120, likes: 7, comments: 2, shares: 1, engagements: 10 } },
    },
  });
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  await prisma.accountAnalyticsSnapshot.create({
    data: {
      userId: USER,
      accountId: X,
      platform: "x",
      day: today,
      status: "ok",
      followers: 42,
      following: 3,
      posts: 9,
    },
  });
  await prisma.socialActivitySync.create({ data: { accountId: THREADS, coverage: "Replies to recent posts" } });
  await prisma.socialActivityItem.create({
    data: {
      id: ITEM,
      userId: USER,
      accountId: THREADS,
      postId: PUBLISHED,
      platform: "threads",
      kind: "reply",
      nativeId: "201",
      nativePostId: "200",
      body: "Nice post",
      author: { id: "fan-1", username: "fan", name: "Fan" },
      eventAt: new Date(),
      canReply: true,
      canLike: true,
    },
  });
  await prisma.connectedAccount.delete({ where: { id: GONE } });

  await prisma.post.create({
    data: { id: DRAFT, userId: USER, status: "draft", message: "Draft fixture", accounts: { connect: { id: X } } },
  });
  await prisma.post.create({
    data: { id: DISCARD, userId: USER, status: "draft", message: "Discard me", accounts: { connect: { id: X } } },
  });

  token = await mintMcpToken(USER);
  const listed = await listToolsOrStatus(token);
  tools = listed.tools!;

  // A scheduled post with a category, a first comment and UTM parameters.
  const category = await call("create_post_category", { name: "Launch", color: "blue" });
  ids.category = (category.category as { id: string }).id;
  const spare = await call("create_post_category", { name: "Spare" });
  ids.spare = (spare.category as { id: string }).id;
  const scheduled = await call("create_post", {
    message: "Scheduled fixture https://example.com/launch",
    accountIds: [X],
    postingMode: "schedule",
    scheduledFor: futureAt(5),
    categoryId: ids.category,
    firstComment: { enabled: true, text: "First comment", delayMinutes: 0 },
    utm: { source: "schemas", campaign: "launch" },
  });
  ids.scheduled = (scheduled.post as { id: string } | undefined)?.id ?? (scheduled.postId as string);
  await call("add_feed_post", {
    platform: "x",
    postId: "900",
    url: "https://x.com/someone/status/900",
    publishedAt: new Date(Date.now() - DAY_MS).toISOString(),
    author: { displayName: "Someone", username: "someone" },
    text: "A feed post",
  });
});

afterAll(async () => {
  await removeUsers([USER, MATE]);
  await prisma.$disconnect();
});

async function call(name: string, args: Record<string, unknown>) {
  const { result, rpcError } = await rawToolCall(token, name, args);
  if (rpcError || !result || result.isError)
    throw new Error(`${name} failed: ${rpcError?.message ?? resultText(result ?? {})}`);
  return result.structuredContent ?? {};
}

const accountTimeZone = { timeZone: "UTC" };
type Case = {
  label: string;
  tool: string;
  args: () => Record<string, unknown>;
  before?: () => void;
  /** Path to an array that must be non-empty, so the schema is checked against real rows. */
  rows?: string;
};

/** Valid calls covering every tool with an output schema, several with more than one data shape. */
const CASES: Case[] = [
  { label: "whats_new", tool: "whats_new", args: () => ({}) },
  { label: "submit_feedback", tool: "submit_feedback", args: () => ({ category: "idea", message: "Schema fixture" }) },
  { label: "read_simplepost_settings", tool: "read_simplepost_settings", args: () => ({}) },
  { label: "get_feed_status", tool: "get_feed_status", args: () => ({}) },
  {
    label: "add_feed_post",
    tool: "add_feed_post",
    args: () => ({
      platform: "bluesky",
      postId: "at://did:plc:fixture/app.bsky.feed.post/1",
      publishedAt: new Date(Date.now() - DAY_MS).toISOString(),
      author: { username: "someone.bsky.social" },
      text: "Another feed post",
    }),
  },
  { label: "get_posting_slots", tool: "get_posting_slots", args: () => ({}) },
  { label: "get_posting_slots (workspace)", tool: "get_posting_slots", args: () => ({ workspaceId: WORKSPACE }) },
  {
    label: "update_posting_slots",
    tool: "update_posting_slots",
    args: () => ({ slots: [{ time: "09:00", weekdays: [0, 1, 2, 3, 4, 5, 6] }] }),
  },
  {
    label: "get_next_posting_slots",
    tool: "get_next_posting_slots",
    args: () => ({ accountIds: [X], categoryId: ids.category, ...accountTimeZone }),
  },
  { label: "list_post_categories", rows: "categories", tool: "list_post_categories", args: () => ({}) },
  { label: "list_post_categories (workspace)", tool: "list_post_categories", args: () => ({ workspaceId: WORKSPACE }) },
  { label: "create_post_category", tool: "create_post_category", args: () => ({ name: "Created", paused: true }) },
  {
    label: "update_post_category",
    tool: "update_post_category",
    args: () => ({ categoryId: ids.category, shuffle: true }),
  },
  { label: "delete_post_category", tool: "delete_post_category", args: () => ({ categoryId: ids.spare }) },
  { label: "list_inbox_items", rows: "items", tool: "list_inbox_items", args: () => ({}) },
  { label: "refresh_inbox", tool: "refresh_inbox", args: () => ({ platforms: ["bluesky"] }) },
  {
    label: "reply_to_inbox_item",
    tool: "reply_to_inbox_item",
    args: () => ({ itemId: ITEM, body: "Thanks", idempotencyKey: "am-s-reply-key-1" }),
    before: () => {
      jest.mocked(listSocialPostComments).mockResolvedValue({
        ok: true,
        data: {
          data: [
            {
              nativeId: "201",
              nativePostId: "200",
              parentNativeId: "200",
              body: "Nice post",
              canReply: true,
              isOwnedByMe: false,
            },
          ],
        },
      } as never);
      jest
        .mocked(replyToSocialComment)
        .mockResolvedValue({ ok: true, data: { nativeId: "202", createdAt: new Date().toISOString() } } as never);
    },
  },
  {
    label: "like_inbox_item",
    tool: "like_inbox_item",
    args: () => ({ itemId: ITEM }),
    before: () => {
      jest.mocked(likeSocialItem).mockResolvedValue({ ok: true, data: {} } as never);
    },
  },
  { label: "list_accounts", rows: "accounts", tool: "list_accounts", args: () => ({}) },
  {
    label: "validate_post",
    tool: "validate_post",
    args: () => ({
      message: "Check https://example.com",
      accountIds: [X, THREADS],
      utm: { source: "schemas" },
      firstComment: { enabled: true, text: "First" },
    }),
  },
  {
    label: "preview_post",
    tool: "preview_post",
    args: () => ({
      message: "Preview https://example.com",
      accountIds: [X],
      postingMode: "schedule",
      scheduledFor: futureAt(6),
      utm: { source: "schemas" },
    }),
  },
  { label: "show_post_preview", tool: "show_post_preview", args: () => ({ postId: ids.scheduled }) },
  {
    label: "create_post (draft)",
    tool: "create_post",
    args: () => ({ message: "Created draft", accountIds: [X], postingMode: "draft" }),
  },
  {
    label: "create_post (scheduled, category, first comment, UTM)",
    tool: "create_post",
    args: () => ({
      message: "Created scheduled https://example.com",
      accountIds: [X],
      postingMode: "schedule",
      scheduledFor: futureAt(7),
      categoryId: ids.category,
      firstComment: { enabled: true, text: "First", delayMinutes: 5 },
      utm: { campaign: "schemas" },
    }),
  },
  { label: "inspect_posts", tool: "inspect_posts", args: () => ({}) },
  { label: "inspect_posts (scheduled post)", tool: "inspect_posts", args: () => ({ postId: ids.scheduled }) },
  { label: "inspect_posts (published post)", tool: "inspect_posts", args: () => ({ postId: PUBLISHED }) },
  {
    label: "inspect_posts (posted)",
    rows: "posts.0.disconnectedPublications",
    tool: "inspect_posts",
    args: () => ({ status: "posted" }),
  },
  { label: "get_schedule", rows: "days", tool: "get_schedule", args: () => ({ view: "month", ...accountTimeZone }) },
  { label: "get_schedule (workspace)", tool: "get_schedule", args: () => ({ workspaceId: WORKSPACE }) },
  { label: "show_schedule", tool: "show_schedule", args: () => ({ view: "week", ...accountTimeZone }) },
  { label: "refresh_analytics", tool: "refresh_analytics", args: () => ({ platforms: ["bluesky"] }) },
  {
    label: "get_analytics_summary",
    tool: "get_analytics_summary",
    args: () => ({ refresh: "none", period: "last_30d" }),
  },
  { label: "list_post_analytics", rows: "posts", tool: "list_post_analytics", args: () => ({ refresh: "none" }) },
  {
    label: "get_post_analytics",
    rows: "posts",
    tool: "get_post_analytics",
    args: () => ({ postIds: [PUBLISHED], refresh: "none" }),
  },
  {
    label: "get_account_analytics",
    rows: "accounts",
    tool: "get_account_analytics",
    args: () => ({ refresh: "none" }),
  },
  {
    label: "update_scheduled_post",
    tool: "update_scheduled_post",
    args: () => ({ postId: ids.scheduled, message: "Updated scheduled https://example.com" }),
  },
  {
    label: "update_scheduled_post (draft)",
    tool: "update_scheduled_post",
    args: () => ({ postId: DRAFT, message: "x" }),
  },
  { label: "discard_scheduled_post", tool: "discard_scheduled_post", args: () => ({ postId: DISCARD }) },
];

/** Cases whose output breaks the declared schema; they run as it.failing. */
const SCHEMA_BUGS: Record<string, string> = {
  // KNOWN BUG: inspect_posts adds disconnectedPublications, which its closed output schema does not declare (lib/mcp/tools/posts.ts:778)
  inspect_posts: "disconnectedPublications is undeclared",
  "inspect_posts (published post)": "disconnectedPublications is undeclared",
  "inspect_posts (posted)": "disconnectedPublications is undeclared",
  // KNOWN BUG: post categories now include paused (lib/db/index.ts:46), which the post category schema does not declare (lib/mcp/tools/scheduling.ts:66)
  "create_post (scheduled, category, first comment, UTM)": "category.paused is undeclared",
  "inspect_posts (scheduled post)": "category.paused is undeclared",
  update_scheduled_post: "category.paused is undeclared",
};

const outputSchemaOf = (name: string) => tools.find((tool) => tool.name === name)?.outputSchema;

it("covers every tool that declares an output schema", () => {
  const declared = tools.filter((tool) => tool.outputSchema).map((tool) => tool.name);
  const covered = new Set([...CASES.map((entry) => entry.tool), ...Object.keys(SKIPPED)]);
  expect(declared.filter((name) => !covered.has(name))).toEqual([]);
  expect([...covered].filter((name) => !declared.includes(name))).toEqual([]);
});

describe("structuredContent matches the declared output schema", () => {
  const run = async (entry: Case) => {
    const schema = outputSchemaOf(entry.tool);
    expect(schema).toBeDefined();
    entry.before?.();
    const structured = await call(entry.tool, entry.args());
    if (entry.rows) {
      const rows = entry.rows
        .split(".")
        .reduce<unknown>((value, key) => (value as Record<string, unknown>)?.[key], structured);
      expect(rows).toEqual(expect.arrayContaining([expect.anything()]));
    }
    expect(strictSchemaErrors(schema!, structured)).toEqual([]);
  };
  it.each(CASES.filter((entry) => !SCHEMA_BUGS[entry.label]).map((entry) => [entry.label, entry] as const))(
    "%s",
    async (_label, entry) => run(entry),
  );
  const failing = CASES.filter((entry) => SCHEMA_BUGS[entry.label]);
  if (failing.length > 0)
    it.failing.each(failing.map((entry) => [entry.label, entry] as const))("%s", async (_label, entry) => run(entry));
});
