import {
  getInstagramAccountMention,
  listAccountMentions,
  likeSocialItem,
  listSocialPostComments,
  listSocialPostQuotes,
  replyToSocialComment,
} from "@simple-post/sdk";

import { upsertConnectedAccount } from "@/lib/oauth/upsert";
import { prisma } from "@/lib/prisma";
import { encryptConnectedAccountSecrets } from "@/lib/security/connected-account-secrets";
import {
  getSocialInbox,
  matchInstagramComment,
  receiveInstagramMention,
  refreshSocialInbox,
  runBackgroundInboxRefresh,
  sendSocialLike,
  sendSocialReply,
} from "@/lib/social/activity";

jest.mock("@simple-post/sdk", () => ({
  ...jest.requireActual("@simple-post/sdk"),
  getInstagramAccountMention: jest.fn(),
  listAccountMentions: jest.fn(),
  likeSocialItem: jest.fn(),
  listSocialPostComments: jest.fn(),
  listSocialPostQuotes: jest.fn(),
  replyToSocialComment: jest.fn(),
}));
jest.mock("@/lib/oauth/credential-health", () => ({
  refreshConnectedAccountIfNeeded: async (account: { credentialRefreshBlockedAt: Date | null }) =>
    account.credentialRefreshBlockedAt
      ? { account, error: "Reconnect this account", status: { state: "reauth_required" } }
      : { account },
  getConnectedAccountCredentialStatus: (account: { credentialRefreshBlockedAt: Date | null }) => ({
    state: account.credentialRefreshBlockedAt ? "reauth_required" : "active",
  }),
}));

const userId = "social-review-owner";
const otherUserId = "social-review-other";
const postId = "social-review-post";
const accountId = "social-review-account";
const itemId = "social-review-item";
const userIds = [userId, otherUserId];
const input = { itemId, body: "Local fixture reply", idempotencyKey: "social-review-reply-key" };

beforeEach(async () => {
  jest.resetAllMocks();
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.user.createMany({
    data: userIds.map((id) => ({ id, email: `${id}@example.invalid`, name: "Local review" })),
  });
  await prisma.userFeature.create({ data: { userId, feature: "SOCIAL_INBOX" } });
  await prisma.userFeature.create({ data: { userId, feature: "ENGAGEMENT_ADVANCED" } });
  await prisma.connectedAccount.create({
    data: {
      id: accountId,
      userId,
      platform: "x",
      platformAccountId: "101",
      scope: "like.write",
      ...encryptConnectedAccountSecrets({ accessToken: "local-fixture-token" }),
    },
  });
  await prisma.post.create({
    data: {
      id: postId,
      userId,
      status: "failed",
      message: "Local fixture",
      publishedAt: new Date(),
      accounts: { connect: { id: accountId } },
      accountResults: { [accountId]: { accountId, success: true, postId: "500" } },
    },
  });
  await prisma.socialActivityItem.create({
    data: {
      id: itemId,
      userId,
      accountId,
      postId,
      platform: "x",
      kind: "comment",
      nativeId: "501",
      nativePostId: "500",
      body: "Local cached comment",
      canReply: true,
      canLike: true,
      eventAt: new Date(),
    },
  });
  jest.mocked(replyToSocialComment).mockResolvedValue({
    ok: true,
    data: { nativeId: "502", createdAt: new Date().toISOString() },
  });
  jest.mocked(likeSocialItem).mockResolvedValue({ ok: true, data: { liked: true } });
});

afterAll(async () => {
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.$disconnect();
});

it("requires a live grant and rejects another user's item before making provider calls", async () => {
  await expect(getSocialInbox(otherUserId)).rejects.toThrow("Social inbox is not enabled");
  await expect(refreshSocialInbox(otherUserId)).rejects.toThrow("Social inbox is not enabled");
  await prisma.userFeature.create({ data: { userId: otherUserId, feature: "SOCIAL_INBOX" } });
  const otherInbox = await getSocialInbox(otherUserId);
  expect(otherInbox.items).toEqual([]);
  await expect(sendSocialReply(otherUserId, input)).rejects.toThrow("Social inbox item not found");
  await expect(sendSocialLike(otherUserId, itemId)).rejects.toThrow("Social inbox item not found");
  await prisma.userFeature.deleteMany({ where: { userId } });
  await expect(sendSocialReply(userId, input)).rejects.toThrow("Social inbox is not enabled");
  expect(listSocialPostComments).not.toHaveBeenCalled();
  expect(replyToSocialComment).not.toHaveBeenCalled();
  expect(likeSocialItem).not.toHaveBeenCalled();
});

it("enforces platform grants for cached items, refreshes and direct inbox actions", async () => {
  const unrestricted = await getSocialInbox(userId);
  expect(unrestricted.items.map(({ id }) => id)).toContain(itemId);
  await prisma.userFeature.update({
    where: { userId_feature: { userId, feature: "SOCIAL_INBOX" } },
    data: { restrictPlatforms: true, platforms: ["threads"] },
  });
  const inbox = await getSocialInbox(userId, { platform: "x", accountId });
  expect(inbox.items).toEqual([]);
  expect(inbox.accounts).toEqual([]);
  await refreshSocialInbox(userId, { platform: "x" });
  await runBackgroundInboxRefresh();
  await expect(sendSocialReply(userId, input)).rejects.toThrow("Social inbox item not found");
  await expect(sendSocialLike(userId, itemId)).rejects.toThrow("Social inbox item not found");
  expect(listSocialPostComments).not.toHaveBeenCalled();
  expect(replyToSocialComment).not.toHaveBeenCalled();
  expect(likeSocialItem).not.toHaveBeenCalled();
});

it("deduplicates concurrent writes and removes a confirmed reply from Needs reply", async () => {
  const results = await Promise.all(Array.from({ length: 6 }, () => sendSocialReply(userId, input)));
  expect(results.some((result) => result.status === "sent")).toBe(true);
  expect(replyToSocialComment).toHaveBeenCalledTimes(1);
  expect(await sendSocialReply(userId, input)).toMatchObject({ status: "sent" });
  await expect(sendSocialReply(userId, { ...input, body: "Different reply" })).rejects.toThrow(
    "belongs to a different reply",
  );
  await Promise.all(Array.from({ length: 6 }, () => sendSocialLike(userId, itemId)));
  expect(likeSocialItem).toHaveBeenCalledTimes(1);
  const awaiting = await getSocialInbox(userId, { needsReply: true });
  const inbox = await getSocialInbox(userId);
  expect(awaiting.items).toEqual([]);
  expect(inbox.items[0]).toMatchObject({ liked: true, reply: { status: "sent" } });
});

it("keeps an uncertain receipt and blocks a different key while delivery is unresolved", async () => {
  jest.mocked(replyToSocialComment).mockResolvedValue({
    ok: false,
    error: { code: "uncertain", message: "Local fixture ambiguous delivery" },
  });
  await expect(sendSocialReply(userId, input)).resolves.toMatchObject({ status: "uncertain" });
  await expect(sendSocialReply(userId, input)).resolves.toMatchObject({ status: "uncertain" });
  await expect(sendSocialReply(userId, { ...input, idempotencyKey: "different-intent-key" })).rejects.toThrow(
    "already pending",
  );
  expect(replyToSocialComment).toHaveBeenCalledTimes(1);
});

it("advances reply and quote cursors on successful destinations, excluding self activity", async () => {
  const makeItem = (nativeId: string, authorId: string, createdAt: string) => ({
    nativeId,
    nativePostId: "500",
    body: nativeId,
    author: { id: authorId },
    canReply: true,
    createdAt,
  });
  jest
    .mocked(listSocialPostComments)
    .mockResolvedValueOnce({
      ok: true,
      data: {
        data: [makeItem("503", "999", "2026-11-01T00:00:00.000Z"), makeItem("504", "101", "2026-11-01T00:00:00.000Z")],
        nextCursor: "next-page",
      },
    })
    .mockResolvedValueOnce({
      ok: true,
      data: { data: [{ ...makeItem("503", "999", "2026-11-01T00:00:00.000Z"), kind: "quote" }] },
    });
  jest.mocked(listSocialPostQuotes).mockResolvedValue({
    ok: true,
    data: { data: [makeItem("505", "999", "2026-11-02T00:00:00.000Z")] },
  });
  await refreshSocialInbox(userId, { reset: true });
  expect(listSocialPostComments).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({ accountId }),
    expect.objectContaining({ nativePostId: "500" }),
    expect.objectContaining({ cursor: "next-page" }),
  );
  const first = await getSocialInbox(userId, { platform: "x", limit: 2 });
  expect(first.items.map((item) => item.body)).toEqual(["Local cached comment", "505"]);
  expect(first.items[1]).toMatchObject({ kind: "quote" });
  const second = await getSocialInbox(userId, { platform: "x", cursor: first.nextCursor });
  expect(second.items).toMatchObject([{ body: "503", kind: "quote" }]);
  const bluesky = await getSocialInbox(userId, { platform: "bluesky" });
  expect(bluesky.items).toEqual([]);
});

it.each(["facebook", "instagram"])("keeps %s self-replies in history and out of the inbox", async (platform) => {
  await prisma.connectedAccount.update({
    where: { id: accountId },
    data: {
      platform,
      username: "OurAccount",
      displayName: "Our Display Name",
      scope:
        platform === "facebook"
          ? "pages_read_engagement,pages_read_user_content,pages_manage_engagement"
          : "instagram_business_manage_comments",
    },
  });
  await prisma.socialActivityItem.update({ where: { id: itemId }, data: { platform } });

  // Before the fix, an already synced reply without author data could appear as incoming.
  const cachedOwnReply = await prisma.socialActivityItem.create({
    data: {
      userId,
      accountId,
      postId,
      platform,
      kind: "reply",
      nativeId: "511",
      nativePostId: "500",
      body: "Previously cached self-reply",
      canReply: true,
      eventAt: new Date(),
    },
  });
  const incoming = {
    nativeId: "501",
    nativePostId: "500",
    author: { id: "801", name: "A reader" },
    body: "First question",
    canReply: true,
  };
  const ownReply = {
    nativeId: "511",
    nativePostId: "500",
    parentNativeId: "501",
    kind: "reply" as const,
    author: platform === "instagram" ? { id: "999", username: "@ouraccount" } : { id: "101" },
    body: "Answered on the platform",
    canReply: true,
  };
  const otherReply = {
    ...ownReply,
    nativeId: "512",
    author: { id: "803", name: "Our Display Name" },
    body: "Follow-up from a different reader",
  };
  jest.mocked(listSocialPostComments).mockResolvedValueOnce({
    ok: true,
    data: { data: [ownReply, incoming, otherReply] },
  });
  await refreshSocialInbox(userId, { reset: true, platforms: [platform] });

  const inbox = await getSocialInbox(userId, { platform });
  expect(inbox.items).toHaveLength(2);
  expect(inbox.items.find((item) => item.id === itemId)).toMatchObject({
    author: { name: "A reader" },
    reply: { status: "sent", body: "Answered on the platform" },
  });
  expect(await getSocialInbox(userId, { platform, needsReply: true })).toMatchObject({
    items: [{ body: "Follow-up from a different reader" }],
  });
  await expect(sendSocialReply(userId, { ...input, itemId: cachedOwnReply.id })).rejects.toThrow(
    "Social inbox item not found",
  );

  // A later provider page with fewer identity fields preserves the known name and receipt.
  jest.mocked(listSocialPostComments).mockResolvedValueOnce({
    ok: true,
    data: {
      data: [
        { ...incoming, author: { id: "801" } },
        { ...ownReply, author: undefined },
      ],
    },
  });
  await refreshSocialInbox(userId, { reset: true, platforms: [platform] });
  const refreshed = await getSocialInbox(userId, { platform });
  expect(refreshed.items.find((item) => item.id === itemId)?.author?.name).toBe("A reader");
  expect(await prisma.socialActivityReply.count({ where: { activityItemId: itemId } })).toBe(1);

  // If sync cached an unidentified reply before the send receipt arrived, hide it immediately.
  await prisma.socialActivityItem.create({
    data: {
      userId,
      accountId,
      postId,
      platform,
      kind: "reply",
      nativeId: "502",
      nativePostId: "500",
      body: "Local fixture reply",
      canReply: true,
      eventAt: new Date(),
    },
  });
  const itemToReplyTo = inbox.items.find((item) => item.body === otherReply.body)!;
  await expect(sendSocialReply(userId, { ...input, itemId: itemToReplyTo.id })).resolves.toMatchObject({
    status: "sent",
  });
  const updated = await getSocialInbox(userId, { platform });
  const unanswered = await getSocialInbox(userId, { platform, needsReply: true });
  expect(updated.items).toHaveLength(2);
  expect(unanswered.items).toEqual([]);
});

it("cascades inbox cache, cursors, and receipts when the account is disconnected", async () => {
  await sendSocialReply(userId, input);
  await prisma.socialActivitySync.create({ data: { accountId } });
  await prisma.connectedAccount.delete({ where: { id: accountId } });
  expect(await prisma.socialActivityItem.count({ where: { userId } })).toBe(0);
  expect(await prisma.socialActivityReply.count({ where: { userId } })).toBe(0);
  expect(await prisma.socialActivitySync.count({ where: { accountId } })).toBe(0);
});

it("recognizes a like and direct reply made on X, and clears the like after a complete read", async () => {
  await prisma.connectedAccount.update({ where: { id: accountId }, data: { scope: "like.read like.write" } });
  jest.mocked(listSocialPostComments).mockResolvedValue({
    ok: true,
    data: {
      data: [
        { nativeId: "501", nativePostId: "500", body: "A question", canReply: true, canLike: true },
        {
          nativeId: "502",
          nativePostId: "500",
          parentNativeId: "501",
          author: { id: "101" },
          body: "Answered on X",
          nativeUrl: "https://x.com/i/web/status/502",
          canReply: true,
        },
      ],
    },
  });
  jest.mocked(listSocialPostQuotes).mockResolvedValue({ ok: true, data: { data: [] } });
  const provider = jest.spyOn(globalThis, "fetch");
  try {
    provider.mockResolvedValueOnce(Response.json({ data: [{ id: "501" }], meta: { result_count: 1 } }));
    await refreshSocialInbox(userId, { reset: true });
    expect(provider).toHaveBeenCalledWith(expect.any(URL), expect.objectContaining({ redirect: "error" }));
    const inbox = await getSocialInbox(userId);
    expect(inbox.items).toHaveLength(1);
    expect(inbox.items[0]).toMatchObject({
      liked: true,
      reply: { status: "sent", body: "Answered on X", nativeReplyUrl: "https://x.com/i/web/status/502" },
    });
    const unanswered = await getSocialInbox(userId, { needsReply: true });
    expect(unanswered.items).toEqual([]);
    provider.mockResolvedValueOnce(Response.json({ meta: { result_count: 0 } }));
    await refreshSocialInbox(userId, { reset: true });
    const refreshed = await getSocialInbox(userId);
    expect(refreshed.items[0]).toMatchObject({ liked: false, reply: { status: "sent" } });
  } finally {
    provider.mockRestore();
  }
});

it("resumes automatic reads without disturbing manual pagination or prompting reconnection for a restricted edge", async () => {
  jest.mocked(listSocialPostComments).mockImplementation(async (_, __, { cursor } = {}) => ({
    ok: true,
    data: { data: [], nextCursor: cursor ? `${cursor}-next` : "manual-page" },
  }));
  jest.mocked(listSocialPostQuotes).mockResolvedValue({ ok: true, data: { data: [] } });
  await refreshSocialInbox(userId, { reset: true });
  await prisma.socialActivitySync.update({ where: { accountId }, data: { lastAttemptAt: new Date(0) } });

  jest
    .mocked(listSocialPostComments)
    .mockReset()
    .mockImplementation(async (_, __, { cursor } = {}) => ({
      ok: true,
      data: { data: [], nextCursor: cursor ? String(Number(cursor) + 1) : "1" },
    }));
  await refreshSocialInbox(userId, { automatic: true });
  await prisma.socialActivitySync.update({ where: { accountId }, data: { lastAttemptAt: new Date(0) } });
  jest.mocked(listSocialPostComments).mockResolvedValueOnce({
    ok: false,
    error: { code: "permission_required", message: "This post is restricted" },
  });
  await refreshSocialInbox(userId, { automatic: true });

  expect(listSocialPostComments).toHaveBeenNthCalledWith(4, expect.anything(), expect.anything(), {
    cursor: "3",
    limit: 10,
  });
  expect(listSocialPostQuotes).toHaveBeenCalled();
  const stored = await prisma.socialActivitySync.findUniqueOrThrow({ where: { accountId } });
  expect(stored).toMatchObject({
    providerCursor: "manual-page-next-next-next-next",
    targetIndex: 0,
    phase: "comments",
  });
  const inbox = await getSocialInbox(userId);
  expect(inbox.accounts[0]).toMatchObject({ hasMore: true });
  expect(inbox.accounts[0].permissionUrl).toBeUndefined();
  expect(inbox.accounts[0].error).toBeUndefined();
});

it("reads the newest Bluesky roots first, then resumes paginated quotes and thread segments", async () => {
  const blueskyId = "social-review-bluesky";
  await prisma.connectedAccount.create({
    data: {
      id: blueskyId,
      userId,
      platform: "bluesky",
      platformAccountId: "did:plc:owner",
      ...encryptConnectedAccountSecrets({ accessToken: "local-fixture-token" }),
    },
  });
  const rootIds = [1, 2, 3, 4, 5].map((number) => `root-${number}`);
  for (const [index, rootId] of rootIds.entries()) {
    await prisma.post.create({
      data: {
        userId,
        message: rootId,
        status: "published",
        publishedAt: new Date(Date.now() - index * 60_000),
        accounts: { connect: { id: blueskyId } },
        accountResults: { [blueskyId]: { accountId: blueskyId, success: true, postId: rootId } },
        ...(index === 0 && {
          threadResults: {
            [blueskyId]: [1, 2, 3, 4].map((number) => ({ success: true, postId: `segment-${number}` })),
          },
        }),
      },
    });
  }
  const legacyTarget = { key: "legacy-segment", postId, nativePostId: "legacy-segment" };
  await prisma.socialActivitySync.create({
    data: {
      accountId: blueskyId,
      lastAttemptAt: new Date(0),
      targetSnapshot: {
        targets: [legacyTarget],
        recent: {
          snapshot: { targets: [legacyTarget] },
          index: 0,
          cursor: "old-automatic-page",
          phase: "quotes",
        },
      },
      providerCursor: "manual-page",
    },
  });

  const reads: Array<[string, string, string | undefined]> = [];
  jest.mocked(listSocialPostComments).mockImplementation(async (_, { nativePostId }, { cursor } = {}) => {
    reads.push(["comments", nativePostId, cursor]);
    return {
      ok: true,
      data: {
        data:
          nativePostId === "root-3"
            ? [{ nativeId: "bluesky-reply", nativePostId, body: "Reply on the third newest post", canReply: true }]
            : [],
      },
    };
  });
  jest.mocked(listSocialPostQuotes).mockImplementation(async (_, { nativePostId }, { cursor } = {}) => {
    reads.push(["quotes", nativePostId, cursor]);
    return {
      ok: true,
      data: { data: [], nextCursor: nativePostId === "root-1" && !cursor ? "quotes-page" : undefined },
    };
  });

  const refresh = () => refreshSocialInbox(userId, { automatic: true, platform: "bluesky" });
  await refresh();
  expect(reads).toEqual([
    ["comments", "root-1", undefined],
    ["comments", "root-2", undefined],
    ["comments", "root-3", undefined],
  ]);
  const inbox = await getSocialInbox(userId, { platform: "bluesky" });
  expect(inbox.items).toMatchObject([{ body: "Reply on the third newest post" }]);

  for (let tick = 0; tick < 4; tick += 1) {
    await prisma.socialActivitySync.update({
      where: { accountId: blueskyId },
      data: { lastAttemptAt: new Date(0) },
    });
    await refresh();
  }
  expect(reads.slice(3)).toEqual([
    ["comments", "root-4", undefined],
    ["comments", "root-5", undefined],
    ["quotes", "root-1", undefined],
    ["quotes", "root-1", "quotes-page"],
    ["quotes", "root-2", undefined],
    ["quotes", "root-3", undefined],
    ["quotes", "root-4", undefined],
    ["quotes", "root-5", undefined],
    ["comments", "segment-1", undefined],
    ["quotes", "segment-1", undefined],
    ["comments", "segment-2", undefined],
    ["quotes", "segment-2", undefined],
  ]);
  const stored = await prisma.socialActivitySync.findUniqueOrThrow({ where: { accountId: blueskyId } });
  expect(stored).toMatchObject({
    targetSnapshot: { targets: [legacyTarget] },
    providerCursor: "manual-page",
    targetIndex: 0,
    phase: "comments",
  });
});

async function addPosts(targetAccountId: string, days: number[]) {
  for (const [index, daysAgo] of days.entries()) {
    const at = new Date(Date.now() - daysAgo * 24 * 60 * 60_000 - index * 60_000);
    const nativeId = String(9000 + index);
    await prisma.post.create({
      data: {
        userId,
        message: nativeId,
        status: "published",
        createdAt: at,
        publishedAt: at,
        accounts: { connect: { id: targetAccountId } },
        accountResults: { [targetAccountId]: { accountId: targetAccountId, success: true, postId: nativeId } },
      },
    });
  }
}

function recordReads(commentedPostId?: string) {
  const reads: string[] = [];
  jest.mocked(listSocialPostComments).mockImplementation(async (_, { nativePostId }) => {
    reads.push(`comments ${nativePostId}`);
    return {
      ok: true,
      data: {
        data:
          nativePostId === commentedPostId
            ? [{ nativeId: "late-comment", nativePostId, body: "Comment on an older post", canReply: true }]
            : [],
      },
    };
  });
  jest.mocked(listSocialPostQuotes).mockImplementation(async (_, { nativePostId }) => {
    reads.push(`quotes ${nativePostId}`);
    return { ok: true, data: { data: [] } };
  });
  return reads;
}

const makeDue = (id: string) =>
  prisma.socialActivitySync.update({ where: { accountId: id }, data: { lastAttemptAt: new Date(0) } });

it("alternates automatic checks between the newest posts and older ones from the last 30 days", async () => {
  await prisma.post.deleteMany({ where: { userId } });
  await prisma.connectedAccount.update({ where: { id: accountId }, data: { platform: "youtube" } });
  await addPosts(accountId, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 45]);
  // A post that failed on another network has no publish date.
  await prisma.post.updateMany({ where: { userId, message: "9011" }, data: { status: "failed", publishedAt: null } });
  const reads = recordReads("9009");
  const pass = async () => {
    reads.length = 0;
    await runBackgroundInboxRefresh();
    await makeDue(accountId);
    return reads.map((read) => read.replace("comments ", ""));
  };
  const newest = ["9000", "9001", "9002", "9003", "9004"];

  expect(await pass()).toEqual(newest);
  // The first older batch only holds posts that were just read.
  expect(await pass()).toEqual(newest);
  expect(await pass()).toEqual(["9005", "9006", "9007", "9008", "9009"]);
  const inbox = await getSocialInbox(userId, { platform: "youtube" });
  expect(inbox.items).toMatchObject([{ body: "Comment on an older post" }]);
  expect(await pass()).toEqual(newest);
  expect(await pass()).toEqual(["9010", "9011"]);
  expect(await pass()).toEqual(newest);
});

it("keeps automatic X checks on the newest posts and reads replies before quotes", async () => {
  await prisma.post.deleteMany({ where: { userId } });
  await addPosts(accountId, [0, 1, 2, 3, 4, 5, 6]);
  const reads = recordReads();
  const newest = ["9000", "9001", "9002", "9003", "9004"];
  for (let tick = 0; tick < 12; tick += 1) {
    await runBackgroundInboxRefresh();
    await makeDue(accountId);
  }
  expect(reads).toEqual([
    ...newest.map((id) => `comments ${id}`),
    ...newest.map((id) => `quotes ${id}`),
    "comments 9000",
    "comments 9001",
  ]);
});

it("reaches the tenth newest X post on the second manual check and reports what it found", async () => {
  await prisma.post.deleteMany({ where: { userId } });
  await addPosts(accountId, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const reads = recordReads("9009");
  await expect(refreshSocialInbox(userId, { reset: true })).resolves.toMatchObject({ newItems: 0, hasMore: true });
  expect(reads).toHaveLength(5);
  await expect(refreshSocialInbox(userId)).resolves.toMatchObject({ newItems: 1, hasMore: true });
  expect(reads).toEqual(Array.from({ length: 10 }, (_, index) => `comments ${9000 + index}`));
  expect(await refreshSocialInbox(userId, { automatic: true })).not.toHaveProperty("newItems");
});

it("reports provider restrictions and missing X like permissions alongside a connection with no tracked posts", async () => {
  await prisma.connectedAccount.createMany({
    data: [
      {
        id: "social-review-threads",
        userId,
        platform: "threads",
        platformAccountId: "208",
        accessToken: "local-fixture-token",
        scope: "threads_read_replies",
      },
      {
        id: "social-review-instagram",
        userId,
        platform: "instagram",
        platformAccountId: "209",
        accessToken: "local-fixture-token",
        scope: "instagram_business_manage_comments",
      },
    ],
  });
  await prisma.post.create({
    data: {
      userId,
      message: "Threads fixture",
      status: "published",
      publishedAt: new Date(),
      accounts: { connect: { id: "social-review-threads" } },
      accountResults: { "social-review-threads": { accountId: "social-review-threads", success: true, postId: "601" } },
    },
  });
  jest.mocked(listSocialPostComments).mockImplementation(async ({ platform }) =>
    platform === "threads"
      ? {
          ok: false,
          error: {
            code: "app_permission_required",
            message: "Meta is blocking Inbox access for SimplePost at the app level.",
          },
        }
      : { ok: true, data: { data: [] } },
  );
  jest.mocked(listSocialPostQuotes).mockResolvedValue({ ok: true, data: { data: [] } });

  await refreshSocialInbox(userId, { automatic: true });
  const { accounts } = await getSocialInbox(userId);
  expect(accounts.find(({ platform }) => platform === "threads")).toMatchObject({
    error: expect.stringContaining("app level"),
    permissionUrl: undefined,
  });
  expect(accounts.find(({ platform }) => platform === "x")).toMatchObject({ needsLikePermission: true });
  expect(accounts.find(({ platform }) => platform === "instagram")).toMatchObject({
    noTrackedPosts: true,
    lastCheckedAt: expect.any(String),
  });
});

it("finds a native X like on the second page during a focused manual refresh", async () => {
  await prisma.connectedAccount.update({ where: { id: accountId }, data: { scope: "like.read like.write" } });
  jest.mocked(listSocialPostComments).mockResolvedValue({ ok: true, data: { data: [] } });
  jest.mocked(listSocialPostQuotes).mockResolvedValue({ ok: true, data: { data: [] } });
  const provider = jest.spyOn(globalThis, "fetch");
  try {
    provider
      .mockResolvedValueOnce(Response.json({ data: [{ id: "600" }], meta: { result_count: 1, next_token: "older" } }))
      .mockResolvedValueOnce(Response.json({ data: [{ id: "501" }], meta: { result_count: 1 } }));
    await refreshSocialInbox(userId, { reset: true, platforms: ["x"] });
    expect(provider).toHaveBeenCalledTimes(2);
    expect(new URL(String(provider.mock.calls[1][0])).searchParams.get("pagination_token")).toBe("older");
    const inbox = await getSocialInbox(userId);
    expect(inbox.items[0]).toMatchObject({ liked: true });
  } finally {
    provider.mockRestore();
  }
});

it("syncs due personal and team accounts with no browser and claims them once across overlapping runs", async () => {
  await prisma.userFeature.create({ data: { userId, feature: "TEAM_WORKSPACES" } });
  const workspace = await prisma.teamWorkspace.create({
    data: {
      creatorId: userId,
      name: "Inbox team",
      icon: "team",
      description: "",
      members: { create: { userId, role: "Admin", approver: true } },
    },
  });
  const accounts = [
    { id: "background-bluesky", userId, workspaceId: null, platform: "bluesky" },
    { id: "background-youtube", userId, workspaceId: workspace.id, platform: "youtube" },
    { id: "background-no-grant", userId: otherUserId, workspaceId: null, platform: "bluesky" },
    { id: "background-unsupported", userId, workspaceId: null, platform: "tiktok" },
    { id: "background-backoff", userId, workspaceId: null, platform: "youtube" },
  ];
  for (const account of accounts) {
    await prisma.connectedAccount.create({
      data: { ...account, platformAccountId: account.id, accessToken: "local-fixture-token" },
    });
    await prisma.post.create({
      data: {
        userId: account.userId,
        status: "published",
        message: account.id,
        publishedAt: new Date(),
        accounts: { connect: { id: account.id } },
        accountResults: { [account.id]: { accountId: account.id, success: true, postId: account.id } },
      },
    });
  }
  await prisma.socialActivitySync.create({
    data: { accountId: "background-backoff", retryAt: new Date(Date.now() + 60_000) },
  });

  jest.mocked(listSocialPostComments).mockImplementation(async ({ accountId }, { nativePostId }) =>
    accountId === "background-bluesky" || accountId === "background-youtube"
      ? {
          ok: true,
          data: { data: [{ nativeId: `${nativePostId}-reply`, nativePostId, body: accountId, canReply: true }] },
        }
      : { ok: true, data: { data: [] } },
  );
  jest.mocked(listSocialPostQuotes).mockResolvedValue({ ok: true, data: { data: [] } });
  await Promise.all([runBackgroundInboxRefresh(), runBackgroundInboxRefresh()]);
  const expected = ["background-bluesky", "background-youtube", accountId].sort();
  expect(
    jest
      .mocked(listSocialPostComments)
      .mock.calls.map(([account]) => account.accountId)
      .sort(),
  ).toEqual(expected);
  const personal = await getSocialInbox(userId, { platform: "bluesky" });
  const team = await getSocialInbox(userId, { workspaceId: workspace.id });
  expect(personal.items).toMatchObject([{ body: "background-bluesky" }]);
  expect(team.items).toMatchObject([{ body: "background-youtube" }]);
  await expect(runBackgroundInboxRefresh()).resolves.toMatchObject({ accounts: [] });
});

it.each(["worker", "browser"])("resumes automatic %s reads after the authentication cooldown", async (source) => {
  const poll = () =>
    source === "worker" ? runBackgroundInboxRefresh() : refreshSocialInbox(userId, { automatic: true });
  await prisma.connectedAccount.update({ where: { id: accountId }, data: { platform: "instagram" } });
  jest
    .mocked(listSocialPostComments)
    .mockResolvedValueOnce({ ok: false, error: { code: "authentication", message: "Reconnect this account" } })
    .mockResolvedValue({ ok: true, data: { data: [] } });
  await poll();
  const setLastAttempt = (minutesAgo: number) =>
    prisma.socialActivitySync.update({
      where: { accountId },
      data: { lastAttemptAt: new Date(Date.now() - minutesAgo * 60_000) },
    });
  await setLastAttempt(29);
  await expect(runBackgroundInboxRefresh()).resolves.toMatchObject({ accounts: [], hasMore: false });
  await expect(refreshSocialInbox(userId, { automatic: true })).resolves.toMatchObject({
    accounts: [],
    hasMore: false,
  });
  expect(listSocialPostComments).toHaveBeenCalledTimes(1);

  await setLastAttempt(30);
  await poll();
  expect(listSocialPostComments).toHaveBeenCalledTimes(2);
  await setLastAttempt(2);
  await poll();
  expect(listSocialPostComments).toHaveBeenCalledTimes(3);
});

it("backs off reconnect errors in the browser and reads immediately after reconnecting", async () => {
  await prisma.connectedAccount.update({
    where: { id: accountId },
    data: { platform: "threads", credentialRefreshBlockedAt: new Date() },
  });
  await refreshSocialInbox(userId, { automatic: true });
  const sync = await prisma.socialActivitySync.findUniqueOrThrow({ where: { accountId } });
  expect(sync.lastErrorCode).toBe("authentication");
  // The inbox names the account, so an empty list is not mistaken for no activity.
  await expect(getSocialInbox(userId)).resolves.toMatchObject({ accounts: [{ id: accountId, needsReconnect: true }] });
  await prisma.socialActivitySync.update({
    where: { accountId },
    data: { lastAttemptAt: new Date(Date.now() - 29 * 60_000) },
  });
  await expect(refreshSocialInbox(userId, { automatic: true })).resolves.toMatchObject({
    accounts: [],
    hasMore: false,
  });
  expect(listSocialPostComments).not.toHaveBeenCalled();

  await upsertConnectedAccount({
    userId,
    reconnectAccountId: accountId,
    platform: "threads",
    platformAccountId: "101",
    accessToken: "reconnected-fixture",
    refreshToken: null,
    expiresAt: null,
    scope: "threads_read_replies",
    username: null,
    displayName: null,
    email: null,
    profilePicture: null,
  });
  jest.mocked(listSocialPostComments).mockResolvedValue({ ok: true, data: { data: [] } });
  jest.mocked(listSocialPostQuotes).mockResolvedValue({ ok: true, data: { data: [] } });
  await runBackgroundInboxRefresh();
  expect(listSocialPostComments).toHaveBeenCalledTimes(1);
});

it("keeps the longer X worker interval after the authentication cooldown expires", async () => {
  const env = jest.replaceProperty(process, "env", {
    ...process.env,
    SOCIAL_INBOX_BACKGROUND_X_INTERVAL_MINUTES: "360",
  });
  try {
    await prisma.socialActivitySync.create({
      data: { accountId, lastErrorCode: "authentication", lastAttemptAt: new Date(Date.now() - 31 * 60_000) },
    });
    jest.mocked(listSocialPostComments).mockResolvedValue({ ok: true, data: { data: [] } });
    await expect(runBackgroundInboxRefresh()).resolves.toMatchObject({ accounts: [] });
    expect(listSocialPostComments).not.toHaveBeenCalled();
    await prisma.socialActivitySync.update({
      where: { accountId },
      data: { lastAttemptAt: new Date(Date.now() - 361 * 60_000) },
    });
    await runBackgroundInboxRefresh();
    expect(listSocialPostComments).toHaveBeenCalledTimes(1);
  } finally {
    env.restore();
  }
});

it("allows a manual retry after an authentication error while respecting leases and provider retry times", async () => {
  const future = new Date(Date.now() + 60_000);
  await prisma.socialActivitySync.create({
    data: { accountId, lastErrorCode: "authentication", lastAttemptAt: new Date(), leaseUntil: future },
  });
  jest.mocked(listSocialPostComments).mockResolvedValue({ ok: true, data: { data: [] } });
  jest.mocked(listSocialPostQuotes).mockResolvedValue({ ok: true, data: { data: [] } });
  await refreshSocialInbox(userId);
  await prisma.socialActivitySync.update({ where: { accountId }, data: { leaseUntil: null, retryAt: future } });
  await refreshSocialInbox(userId);
  expect(listSocialPostComments).not.toHaveBeenCalled();

  await prisma.socialActivitySync.update({ where: { accountId }, data: { retryAt: null } });
  await refreshSocialInbox(userId);
  expect(listSocialPostComments).toHaveBeenCalledTimes(1);
});

it("skips LinkedIn comment reads in both scheduler and manual inbox refreshes", async () => {
  await prisma.connectedAccount.update({ where: { id: accountId }, data: { platform: "linkedin" } });
  await runBackgroundInboxRefresh();
  await refreshSocialInbox(userId, { platform: "linkedin", reset: true });
  expect(listSocialPostComments).not.toHaveBeenCalled();
  expect(await prisma.socialActivitySync.findUnique({ where: { accountId } })).toBeNull();
});

it("checks X on a slower schedule with small pages and applies the background pause switch", async () => {
  await prisma.connectedAccount.update({ where: { id: accountId }, data: { scope: "like.read" } });
  jest.mocked(listSocialPostComments).mockResolvedValue({ ok: true, data: { data: [] } });
  jest.mocked(listSocialPostQuotes).mockResolvedValue({ ok: true, data: { data: [] } });
  const provider = jest
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => Response.json({ data: [{ id: "501" }], meta: { result_count: 1 } }));
  const env = jest.replaceProperty(process, "env", {
    ...process.env,
    SOCIAL_INBOX_BACKGROUND_REFRESH: "true",
    SOCIAL_INBOX_BACKGROUND_X_INTERVAL_MINUTES: "360",
  });
  try {
    await runBackgroundInboxRefresh();
    expect(listSocialPostComments).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
      cursor: undefined,
      limit: 10,
    });
    expect(listSocialPostQuotes).not.toHaveBeenCalled();
    const [url] = provider.mock.calls[0];
    expect(String(url)).toContain("max_results=10");
    const inbox = await getSocialInbox(userId);
    expect(inbox.items[0].liked).toBe(true);

    await prisma.socialActivitySync.update({
      where: { accountId },
      data: { lastAttemptAt: new Date(Date.now() - 10 * 60_000) },
    });
    await expect(runBackgroundInboxRefresh()).resolves.toMatchObject({ accounts: [] });
    await prisma.socialActivitySync.update({ where: { accountId }, data: { lastAttemptAt: new Date(0) } });
    process.env.SOCIAL_INBOX_BACKGROUND_X_INTERVAL_MINUTES = "0";
    await expect(runBackgroundInboxRefresh()).resolves.toMatchObject({ accounts: [] });
    process.env.SOCIAL_INBOX_BACKGROUND_X_INTERVAL_MINUTES = "360";
    process.env.SOCIAL_INBOX_BACKGROUND_REFRESH = "false";
    await expect(runBackgroundInboxRefresh()).resolves.toBeUndefined();
    expect(provider).toHaveBeenCalledTimes(1);
    expect(listSocialPostComments).toHaveBeenCalledTimes(1);
    expect(listSocialPostQuotes).not.toHaveBeenCalled();
  } finally {
    provider.mockRestore();
    env.restore();
  }
});

describe("Threads native replies", () => {
  const parent = { nativeId: "501", nativePostId: "500", isOwnedByMe: false, body: "Question", canReply: true };
  const own = {
    ...parent,
    nativeId: "502",
    parentNativeId: "501",
    isOwnedByMe: true,
    body: "Answered in Threads",
    nativeUrl: "https://www.threads.com/@user/post/abc",
  };
  const list = jest.mocked(listSocialPostComments);
  beforeEach(async () => {
    await prisma.connectedAccount.update({
      where: { id: accountId },
      data: { platform: "threads", scope: "threads_read_replies,threads_manage_replies" },
    });
    await prisma.socialActivityItem.update({ where: { id: itemId }, data: { platform: "threads" } });
  });

  it("matches an older parent across pages and excludes answered comments after resync", async () => {
    await prisma.socialActivityItem.delete({ where: { id: itemId } });
    list
      .mockResolvedValueOnce({ ok: true, data: { data: [own], nextCursor: "second" } })
      .mockResolvedValueOnce({ ok: true, data: { data: [parent] } })
      .mockResolvedValue({ ok: true, data: { data: [own, parent] } });
    await refreshSocialInbox(userId, { reset: true, platform: "threads" });
    const inbox = await getSocialInbox(userId);
    expect(inbox.items).toMatchObject([
      { canReply: false, body: "Question", reply: { status: "sent", nativeReplyUrl: own.nativeUrl } },
    ]);
    await refreshSocialInbox(userId, { reset: true, platform: "threads" });
    expect(await prisma.socialActivityReply.count({ where: { accountId } })).toBe(1);
    const unanswered = await getSocialInbox(userId, { needsReply: true });
    expect(unanswered.items).toEqual([]);
    await expect(sendSocialReply(userId, { ...input, itemId: inbox.items[0].id })).rejects.toThrow(
      "already has a reply",
    );
    expect(replyToSocialComment).not.toHaveBeenCalled();
  });

  it("checks all pages before sending and saves a previously unknown native reply", async () => {
    list
      .mockResolvedValueOnce({ ok: true, data: { data: [parent], nextCursor: "more" } })
      .mockResolvedValueOnce({ ok: true, data: { data: [own] } });
    await expect(sendSocialReply(userId, input)).rejects.toThrow("already has a reply");
    expect(replyToSocialComment).not.toHaveBeenCalled();
    const synced = await getSocialInbox(userId);
    expect(synced.items).toMatchObject([{ canReply: false, reply: { status: "sent", body: own.body } }]);
  });

  it("rejects a stale read when another send completed during the check", async () => {
    list.mockImplementationOnce(async () => {
      await prisma.socialActivityReply.create({
        data: {
          userId,
          accountId,
          activityItemId: itemId,
          idempotencyKey: "concurrent-reply",
          body: "Concurrent answer",
          status: "sent",
        },
      });
      return { ok: true, data: { data: [parent] } };
    });
    await expect(sendSocialReply(userId, input)).rejects.toThrow("already has a reply");
    expect(replyToSocialComment).not.toHaveBeenCalled();
    expect(await prisma.socialActivityReply.count({ where: { accountId } })).toBe(1);
  });

  it("blocks unverified sends without consuming the key, then allows a different parent", async () => {
    list
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ ok: true, data: { data: [parent, { ...own, parentNativeId: undefined }] } })
      .mockResolvedValueOnce({ ok: true, data: { data: [] } })
      .mockResolvedValueOnce({
        ok: true,
        data: { data: [parent, { ...own, parentNativeId: "600" }, { ...own, nativeId: "503", isOwnedByMe: false }] },
      });
    for (let i = 0; i < 3; i++) await expect(sendSocialReply(userId, input)).rejects.toThrow("Could not verify");
    expect(replyToSocialComment).not.toHaveBeenCalled();
    await expect(sendSocialReply(userId, input)).resolves.toMatchObject({ status: "sent" });
    await expect(sendSocialReply(userId, input)).resolves.toMatchObject({ status: "sent" });
    expect(replyToSocialComment).toHaveBeenCalledTimes(1);
  });
});
it("serializes paid mention reads across requests and resumes without an owned post or duplicate rows", async () => {
  const prior = process.env.SOCIAL_MENTION_PLATFORMS;
  process.env.SOCIAL_MENTION_PLATFORMS = "x";
  try {
    const mention = {
      nativeId: "702",
      nativePostId: "700",
      kind: "mention" as const,
      body: "@owner hi",
      canReply: true,
    };
    jest.mocked(listAccountMentions).mockResolvedValue({ ok: true, data: { data: [mention] } });
    const refresh = () => refreshSocialInbox(userId, { mentions: true, platform: "x", reset: true });
    await Promise.all([refresh(), refresh()]);
    await refresh();
    expect(listAccountMentions).toHaveBeenCalledTimes(1);
    const inbox = await getSocialInbox(userId, { kind: "mention" });
    expect(inbox.items).toHaveLength(1);
    expect(inbox.items[0].postId).toBeUndefined();
    expect(inbox.items[0].sourcePreview).toBeUndefined();
    await expect(sendSocialReply(userId, { ...input, itemId: inbox.items[0].id })).resolves.toMatchObject({
      status: "sent",
    });
    await prisma.socialMentionSync.updateMany({ where: { accountId }, data: { nextAttemptAt: new Date(0) } });
    await refresh();
    expect(listAccountMentions).toHaveBeenLastCalledWith(
      expect.objectContaining({ accountId }),
      expect.objectContaining({ sinceId: "702", limit: 10 }),
    );
    expect(await prisma.socialActivityItem.count({ where: { accountId, kind: "mention" } })).toBe(1);
  } finally {
    if (prior === undefined) delete process.env.SOCIAL_MENTION_PLATFORMS;
    else process.env.SOCIAL_MENTION_PLATFORMS = prior;
  }
});

it("queues signed Instagram notifications, retries failure, and hydrates a delivery exactly once", async () => {
  const prior = process.env.SOCIAL_MENTION_PLATFORMS;
  process.env.SOCIAL_MENTION_PLATFORMS = "instagram";
  try {
    await prisma.connectedAccount.update({
      where: { id: accountId },
      data: { platform: "facebook", scope: "instagram_basic instagram_manage_comments pages_manage_metadata" },
    });
    await prisma.socialMentionSync.create({ data: { accountId, stream: "instagram", managedInstagramId: "80" } });
    await Promise.all([receiveInstagramMention("80", "90"), receiveInstagramMention("80", "90")]);
    expect(await prisma.instagramMentionDelivery.count({ where: { accountId } })).toBe(1);
    expect(getInstagramAccountMention).not.toHaveBeenCalled();
    jest.mocked(listAccountMentions).mockResolvedValue({ ok: true, data: { data: [], managedInstagramId: "80" } });
    jest
      .mocked(getInstagramAccountMention)
      .mockResolvedValueOnce({ ok: false, error: { code: "rate_limited", message: "Try again" } })
      .mockResolvedValueOnce({
        ok: true,
        data: { nativeId: "ig-mention:90", nativePostId: "90", kind: "mention", body: "@test", canReply: true },
      });
    await refreshSocialInbox(userId, { mentions: true, platform: "instagram" });
    expect(await prisma.instagramMentionDelivery.findFirst({ where: { accountId } })).toMatchObject({
      attempts: 1,
      lastError: "rate_limited",
    });
    await prisma.instagramMentionDelivery.updateMany({ where: { accountId }, data: { nextAttemptAt: new Date(0) } });
    await refreshSocialInbox(userId, { mentions: true, platform: "instagram" });
    expect(await prisma.instagramMentionDelivery.count({ where: { accountId } })).toBe(0);
    const hydrated = await getSocialInbox(userId, { platform: "instagram" });
    expect(hydrated.items).toHaveLength(1);
    await receiveInstagramMention("80", "90");
    await refreshSocialInbox(userId, { mentions: true, platform: "instagram" });
    expect(getInstagramAccountMention).toHaveBeenCalledTimes(2);
  } finally {
    if (prior === undefined) delete process.env.SOCIAL_MENTION_PLATFORMS;
    else process.env.SOCIAL_MENTION_PLATFORMS = prior;
  }
});

it("limits LinkedIn mention reads and actions to the connecting owner's web inbox", async () => {
  await prisma.socialActivityItem.update({
    where: { id: itemId },
    data: { kind: "mention", platform: "linkedin", postId: null },
  });
  const web = await getSocialInbox(userId);
  expect(web.items).toMatchObject([{ id: itemId, canReply: false }]);
  const external = await getSocialInbox(userId, { hideLinkedInMentions: true });
  expect(external.items).toHaveLength(0);
  await expect(sendSocialReply(userId, { ...input, hideLinkedInMentions: true })).rejects.toThrow("not found");
  await expect(sendSocialLike(userId, itemId, null, true, true)).rejects.toThrow("not found");
});

it("promotes a mention to an owned reply when the same native item is subsequently found in a conversation", async () => {
  await prisma.socialActivityItem.update({ where: { id: itemId }, data: { kind: "mention", postId: null } });
  jest.mocked(listSocialPostComments).mockResolvedValue({
    ok: true,
    data: {
      data: [
        { nativeId: "501", nativePostId: "500", body: "Hello", kind: "reply", author: { id: "99" }, canReply: true },
      ],
    },
  });
  jest.mocked(listSocialPostQuotes).mockResolvedValue({ ok: true, data: { data: [] } });
  await refreshSocialInbox(userId, { platform: "x", reset: true });
  expect(await prisma.socialActivityItem.findUnique({ where: { id: itemId } })).toMatchObject({
    kind: "reply",
    postId,
  });
});

it("does not fetch LinkedIn mentions for external or non-owner refreshes", async () => {
  const original = process.env.SOCIAL_MENTION_PLATFORMS;
  process.env.SOCIAL_MENTION_PLATFORMS = "linkedin";
  try {
    await prisma.connectedAccount.update({
      where: { id: accountId },
      data: {
        platform: "linkedin",
        platformAccountId: "urn:li:organization:123",
        scope: "rw_organization_admin w_organization_social_feed",
      },
    });
    const web = await getSocialInbox(userId);
    expect(web.accounts).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: accountId, mentionStreams: ["linkedin"] })]),
    );
    await refreshSocialInbox(userId, { mentions: true, hideLinkedInMentions: true });
    expect(listAccountMentions).not.toHaveBeenCalled();
  } finally {
    if (original === undefined) delete process.env.SOCIAL_MENTION_PLATFORMS;
    else process.env.SOCIAL_MENTION_PLATFORMS = original;
  }
});

describe("Instagram one-time public reply", () => {
  const event = () => matchInstagramComment("101", "500", "605", "palette");
  const row = {
    nativeId: "605",
    nativePostId: "500",
    body: "palette",
    author: { id: "201", username: "visitor" },
    canReply: true,
  };
  beforeEach(async () => {
    await prisma.connectedAccount.update({
      where: { id: accountId },
      data: { platform: "instagram", scope: "instagram_business_basic instagram_business_manage_comments" },
    });
    await prisma.instagramReplyRule.create({
      data: {
        postId,
        accountId,
        mediaId: "500",
        keyword: "palette",
        body: "Here are the colors!",
        createdAt: new Date(Date.now() - 10_000),
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    jest
      .mocked(listSocialPostComments)
      .mockResolvedValue({ ok: true, data: { data: [{ ...row, createdAt: new Date().toISOString() }] } });
  });
  it("matches the exact owner and keyword, confirms via Graph and reserves once across concurrent events", async () => {
    await matchInstagramComment("100", "500", "605", "palette");
    await matchInstagramComment("101", "500", "605", "palettes");
    expect(listSocialPostComments).not.toHaveBeenCalled();
    await Promise.all([event(), event()]);
    await event();
    expect(replyToSocialComment).toHaveBeenCalledTimes(1);
    expect(replyToSocialComment).toHaveBeenCalledWith(
      expect.objectContaining({ text: "Here are the colors!", target: expect.objectContaining({ nativeId: "605" }) }),
    );
    expect(await prisma.instagramReplyRule.count({ where: { accountId } })).toBe(0);
    expect(await prisma.socialActivityReply.findFirst({ where: { accountId } })).toMatchObject({ status: "sent" });
  });
  it("ignores old, self-authored, changed and nested comments, inactive rules and switched logins", async () => {
    for (const change of [
      { createdAt: new Date(0).toISOString() },
      { author: { id: "101" } },
      { body: "changed" },
      { parentNativeId: "88" },
    ]) {
      jest.mocked(listSocialPostComments).mockResolvedValueOnce({
        ok: true,
        data: { data: [{ ...row, createdAt: new Date().toISOString(), ...change }] },
      });
      await event();
    }
    await prisma.connectedAccount.update({
      where: { id: accountId },
      data: { tokenMetadata: { instagramLogin: "facebook" } },
    });
    await event();
    await prisma.instagramReplyRule.updateMany({ where: { accountId }, data: { expiresAt: new Date(0) } });
    await event();
    expect(listSocialPostComments).toHaveBeenCalledTimes(4);
    expect(replyToSocialComment).not.toHaveBeenCalled();
  });
});
