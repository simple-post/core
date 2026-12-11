import { likeSocialItem, replyToSocialComment } from "@simple-post/sdk";

import { getFeed, likeFeedItem, markFeedItemSeen, replyToFeedItem } from "@/lib/feed/store";
import { generateAccessToken, hashValue } from "@/lib/mcp/oauth";
import { prisma } from "@/lib/prisma";
import { encryptConnectedAccountSecrets } from "@/lib/security/connected-account-secrets";
import { callTool, modernRequest, POST } from "@/tests/mcp-request";

jest.mock("@simple-post/sdk", () => ({
  ...jest.requireActual("@simple-post/sdk"),
  likeSocialItem: jest.fn(),
  replyToSocialComment: jest.fn(),
}));
jest.mock("@/lib/oauth/credential-health", () => ({
  refreshConnectedAccountIfNeeded: async (account: unknown) => ({ account }),
}));

const userId = "feed-fixture";
const otherUser = "feed-fixture-other";
const token = generateAccessToken();
const readToken = generateAccessToken();
const otherToken = generateAccessToken();

function post(id: string, publishedAt: string, extra: Record<string, unknown> = {}) {
  return {
    platform: "x",
    postId: id,
    url: `https://x.com/someone/status/${id}`,
    publishedAt,
    author: { displayName: "Someone", username: "someone", profilePictureUrl: "https://example.com/a.jpg" },
    text: `Post ${id}`,
    ...extra,
  };
}

beforeAll(async () => {
  const expiresAt = new Date(Date.now() + 86_400_000);
  for (const [id, features] of [
    [userId, { create: { feature: "FEED" as const } }],
    [otherUser, undefined],
  ] as const) {
    await prisma.user.create({
      data: { id, name: id, email: `${id}@example.invalid`, features, freeTrial: { create: { expiresAt } } },
    });
  }
  await prisma.mcpOAuthClient.create({
    data: {
      clientId: userId,
      name: "Feed fixture",
      redirectUris: [],
      accessTokens: {
        create: [
          { userId, tokenHash: hashValue(token), scope: "posts:read posts:write", expiresAt },
          { userId, tokenHash: hashValue(readToken), scope: "posts:read", expiresAt },
          { userId: otherUser, tokenHash: hashValue(otherToken), scope: "posts:read posts:write", expiresAt },
        ],
      },
    },
  });
  await prisma.connectedAccount.create({
    data: {
      id: "feed-fixture-x",
      platform: "twitter",
      userId,
      platformAccountId: "42",
      username: "me",
      scope: "tweet.read tweet.write users.read like.read like.write offline.access",
      ...encryptConnectedAccountSecrets({ accessToken: "fixture" }),
    },
  });
});

afterAll(async () => {
  await prisma.mcpOAuthClient.deleteMany({ where: { clientId: userId } });
  await prisma.user.deleteMany({ where: { id: { in: [userId, otherUser] } } });
  await prisma.$disconnect();
});

it("advertises Feed tools only to granted accounts and by scope", async () => {
  for (const [name, credential] of [
    ["add_feed_post", otherToken],
    ["get_feed_status", otherToken],
    ["add_feed_post", readToken],
  ]) {
    const response = await POST(
      modernRequest("tools/call", { name, arguments: post("1", "2026-12-01T10:00:00Z") }, credential),
    );
    expect(await response.json()).toMatchObject({ error: { message: `Tool ${name} not found` } });
  }
  expect(await prisma.feedItem.count({ where: { userId: { in: [userId, otherUser] } } })).toBe(0);
  const empty = await callTool("get_feed_status", {}, readToken);
  expect(empty.structuredContent).toEqual({
    unreadCount: 0,
    total: 0,
    latestPublishedAt: null,
  });
});

it("queues posts oldest first, deduplicates, and resumes after the last seen post", async () => {
  const newer = await callTool(
    "add_feed_post",
    post("300", "2026-12-03T10:00:00Z", {
      replyTo: [{ author: { username: "parent" }, text: "Parent", publishedAt: "2026-12-03T09:00:00Z" }],
      quote: {
        author: { username: "quoted" },
        text: "Quoted",
        media: [{ type: "image", url: "https://example.com/q.jpg" }],
      },
    }),
    token,
  );
  expect(newer.structuredContent).toMatchObject({
    created: true,
    unreadCount: 1,
    actions: { like: true, reply: true },
  });
  // The X post ID is derived from the status URL when postId is omitted.
  const older = await callTool("add_feed_post", { ...post("100", "2026-12-01T10:00:00Z"), postId: undefined }, token);
  expect(older.structuredContent).toMatchObject({ created: true, unreadCount: 2 });
  const duplicate = await callTool("add_feed_post", { ...post("100", "2026-12-01T10:00:00Z"), text: "edited" }, token);
  expect(duplicate.structuredContent).toMatchObject({ id: older.structuredContent.id, created: false, unreadCount: 2 });

  const first = await getFeed(userId);
  expect(first.unread.map((item) => item.content.text)).toEqual(["Post 100", "Post 300"]);
  expect(first.unread[1].content).toMatchObject({ replyTo: [{ text: "Parent" }], quote: { text: "Quoted" } });
  expect(first.accounts).toEqual([expect.objectContaining({ id: "feed-fixture-x", platform: "x" })]);

  expect(await markFeedItemSeen(userId, first.unread[0].id)).toEqual({ unreadCount: 1 });
  expect(await markFeedItemSeen(userId, first.unread[0].id)).toEqual({ unreadCount: 1 });
  await expect(markFeedItemSeen(otherUser, first.unread[1].id)).rejects.toThrow();

  // A late arrival older than everything still unread is next in line.
  await callTool("add_feed_post", post("200", "2026-12-02T10:00:00Z"), token);
  const resumed = await getFeed(userId);
  expect(resumed.history.map((item) => item.content.text)).toEqual(["Post 100"]);
  expect(resumed.unread.map((item) => item.content.text)).toEqual(["Post 200", "Post 300"]);
  expect(resumed.unreadCount).toBe(2);

  const paged = await getFeed(userId, { limit: 1 });
  expect(paged.hasMore).toBe(true);
  const next = await getFeed(userId, { after: paged.unread[0].id, limit: 1 });
  expect(next.unread.map((item) => item.content.text)).toEqual(["Post 300"]);
  expect(next.hasMore).toBe(false);

  const status = await callTool("get_feed_status", {}, readToken);
  expect(status.structuredContent).toEqual({
    unreadCount: 2,
    total: 3,
    latestPublishedAt: "2026-12-03T10:00:00.000Z",
  });
});

it("likes and comments as the connected account and records the outcome", async () => {
  const item = await prisma.feedItem.findFirstOrThrow({ where: { userId, nativeId: "300" } });
  jest.mocked(likeSocialItem).mockResolvedValue({ ok: true, data: { liked: true } });
  const liked = await likeFeedItem(userId, item.id);
  expect(liked.like).toMatchObject({ liked: true, status: "sent" });
  expect(jest.mocked(likeSocialItem).mock.calls[0][0]).toMatchObject({
    account: { accountId: "feed-fixture-x", platformAccountId: "42" },
    target: { nativeId: "300" },
  });
  await likeFeedItem(userId, item.id);
  expect(likeSocialItem).toHaveBeenCalledTimes(1);

  jest.mocked(replyToSocialComment).mockResolvedValueOnce({
    ok: false,
    error: { code: "permission_required", message: "Replies are limited." },
  } as never);
  const failed = await replyToFeedItem(userId, item.id, { body: "Nice" });
  expect(failed.reply).toMatchObject({ status: "failed", error: "Replies are limited." });

  jest.mocked(replyToSocialComment).mockResolvedValueOnce({
    ok: true,
    data: { nativeId: "301", nativeUrl: "https://x.com/i/web/status/301", createdAt: new Date().toISOString() },
  });
  const sent = await replyToFeedItem(userId, item.id, { body: " Great point " });
  expect(sent.reply).toEqual({
    status: "sent",
    body: "Great point",
    nativeUrl: "https://x.com/i/web/status/301",
    error: null,
  });
  expect(jest.mocked(replyToSocialComment).mock.calls[1][0]).toMatchObject({
    text: "Great point",
    target: { nativeId: "300" },
  });
  await expect(replyToFeedItem(userId, item.id, { body: "Again" })).rejects.toThrow("already commented");
  await expect(likeFeedItem(otherUser, item.id)).rejects.toThrow();
});

it("refuses actions that the platform or post cannot support", async () => {
  const added = await callTool(
    "add_feed_post",
    {
      platform: "linkedin",
      publishedAt: "2026-12-04T10:00:00Z",
      author: { displayName: "Someone" },
      text: "LinkedIn post",
      dedupeKey: "linkedin-1",
    },
    token,
  );
  expect(added.structuredContent).toMatchObject({ created: true, actions: { like: false, reply: false } });
  await expect(likeFeedItem(userId, added.structuredContent.id)).rejects.toThrow("Likes are unavailable");
  const invalid = await callTool(
    "add_feed_post",
    { ...post("x", "2026-12-04T10:00:00Z"), postId: "not-a-number" },
    token,
  );
  expect(invalid.isError).toBe(true);
});

it("cannot bypass native ID deduplication by changing an agent key", async () => {
  const duplicate = await callTool(
    "add_feed_post",
    post("300", "2026-12-03T10:00:00Z", { dedupeKey: "new-key" }),
    token,
  );
  expect(duplicate.structuredContent).toMatchObject({ created: false });
  expect(await prisma.feedItem.count({ where: { userId, nativeId: "300" } })).toBe(1);
});

it("will not submit an interrupted comment again after the pending timeout", async () => {
  const item = await prisma.feedItem.create({
    data: {
      userId,
      platform: "x",
      nativeId: "400",
      dedupeKey: "x:400",
      publishedAt: new Date(),
      content: {},
      replyStatus: "pending",
      replyAttemptAt: new Date(Date.now() - 95_000),
      replyBody: "Already sent?",
    },
  });
  jest.mocked(replyToSocialComment).mockClear();
  const { unread } = await getFeed(userId);
  expect(unread.find((entry) => entry.id === item.id)?.reply?.status).toBe("uncertain");
  await expect(replyToFeedItem(userId, item.id, { body: "Already sent?" })).rejects.toMatchObject({ statusCode: 409 });
  expect(replyToSocialComment).not.toHaveBeenCalled();
  const stored = await prisma.feedItem.findUniqueOrThrow({ where: { id: item.id } });
  expect(stored.replyAttemptAt).toEqual(item.replyAttemptAt);
});

it("enforces read-only trial access before contacting a provider", async () => {
  const item = await prisma.feedItem.create({
    data: {
      userId,
      platform: "x",
      nativeId: "500",
      dedupeKey: "x:500",
      publishedAt: new Date(),
      content: {},
    },
  });
  const { startsAt, expiresAt } = await prisma.freeTrial.findUniqueOrThrow({ where: { userId } });
  await prisma.freeTrial.update({
    where: { userId },
    data: { startsAt: new Date(Date.now() - 86_400_000), expiresAt: new Date(Date.now() - 1000) },
  });
  jest.mocked(replyToSocialComment).mockClear();
  jest.mocked(likeSocialItem).mockClear();
  try {
    await expect(getFeed(userId)).resolves.toMatchObject({ accounts: [expect.objectContaining({ canLike: true })] });
    await expect(replyToFeedItem(userId, item.id, { body: "No access" })).rejects.toMatchObject({ statusCode: 402 });
    await expect(likeFeedItem(userId, item.id)).rejects.toMatchObject({ statusCode: 402 });
    expect(replyToSocialComment).not.toHaveBeenCalled();
    expect(likeSocialItem).not.toHaveBeenCalled();
  } finally {
    await prisma.freeTrial.update({ where: { userId }, data: { startsAt, expiresAt } });
  }
});

it("disables X likes when the selected account lacks permission without exposing its scopes", async () => {
  const id = "feed-fixture-x";
  const { scope } = await prisma.connectedAccount.findUniqueOrThrow({ where: { id } });
  await prisma.connectedAccount.update({ where: { id }, data: { scope: "tweet.read tweet.write" } });
  try {
    const { accounts } = await getFeed(userId);
    const account = accounts?.[0];
    expect(account).toMatchObject({ id, canLike: false });
    expect(account).not.toHaveProperty("scope");
  } finally {
    await prisma.connectedAccount.update({ where: { id }, data: { scope } });
  }
});
