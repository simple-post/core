import { likeSocialItem, listSocialPostComments, listSocialPostQuotes, replyToSocialComment } from "@simple-post/sdk";

import { generateAccessToken, hashValue } from "@/lib/mcp/oauth";
import { prisma } from "@/lib/prisma";
import { encryptConnectedAccountSecrets } from "@/lib/security/connected-account-secrets";
import { getSocialInbox } from "@/lib/social/activity";
import { callTool } from "@/tests/mcp-request";

jest.mock("@simple-post/sdk", () => ({
  ...jest.requireActual("@simple-post/sdk"),
  likeSocialItem: jest.fn(),
  listSocialPostComments: jest.fn(),
  listSocialPostQuotes: jest.fn(),
  replyToSocialComment: jest.fn(),
}));
jest.mock("@/lib/oauth/credential-health", () => ({
  refreshConnectedAccountIfNeeded: async (account: unknown) => ({ account }),
  getConnectedAccountCredentialStatus: () => ({ state: "active" }),
}));

const userId = "mcp-inbox-fixture";
const token = generateAccessToken();
const readToken = generateAccessToken();
const hiddenAccount = "fixture-channel";
const hiddenItem = "fixture-video-comment";

beforeAll(async () => {
  const expiresAt = new Date(Date.now() + 86_400_000);
  await prisma.user.create({
    data: {
      id: userId,
      name: "Inbox fixture",
      email: "mcp-inbox@example.invalid",
      features: { create: { feature: "SOCIAL_INBOX" } },
      freeTrial: { create: { expiresAt } },
    },
  });
  await prisma.mcpOAuthClient.create({
    data: {
      clientId: userId,
      name: "Fixture",
      redirectUris: [],
      accessTokens: {
        create: [
          { userId, tokenHash: hashValue(token), scope: "posts:read posts:write", expiresAt },
          { userId, tokenHash: hashValue(readToken), scope: "posts:read", expiresAt },
        ],
      },
    },
  });
  for (const [platform, accountId, itemId] of [
    ["threads", "fixture-threads", "fixture-thread-reply"],
    ["youtube", hiddenAccount, hiddenItem],
  ]) {
    await prisma.connectedAccount.create({
      data: {
        id: accountId,
        platform,
        userId,
        platformAccountId: accountId,
        ...encryptConnectedAccountSecrets({ accessToken: "fixture" }),
        socialActivitySync: { create: { coverage: `coverage for ${accountId}` } },
      },
    });
    const post = await prisma.post.create({
      data: {
        userId,
        status: "published",
        message: "Local post",
        accounts: { connect: { id: accountId } },
        accountResults: { [accountId]: { accountId, success: true, postId: "100" } },
      },
    });
    await prisma.socialActivityItem.create({
      data: {
        id: itemId,
        userId,
        accountId,
        postId: post.id,
        platform,
        kind: "reply",
        nativeId: "101",
        nativePostId: "100",
        body: itemId,
        eventAt: new Date(),
        canReply: true,
        canLike: true,
      },
    });
  }
});
afterAll(async () => {
  await prisma.mcpOAuthClient.deleteMany({ where: { clientId: userId } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});

it.each([
  [{}, true],
  [{ platform: "instagram" }, false],
  [{ platforms: ["threads"] }, true],
  [{ platforms: ["youtube", "threads"] }, true],
  [{ accountId: "fixture-threads" }, true],
] as const)("limits items and account sync metadata for %j", async (args, hasThreadsItem) => {
  const result = await callTool("list_inbox_items", args, readToken);
  expect(result.structuredContent.canManage).toBe(false);
  expect(result.structuredContent.items).toMatchObject(hasThreadsItem ? [{ id: "fixture-thread-reply" }] : []);
  expect(JSON.stringify(result)).not.toContain(hiddenAccount);
  expect(JSON.stringify(result)).not.toContain(hiddenItem);
  if (hasThreadsItem)
    expect(result.structuredContent.accounts).toMatchObject([
      { id: "fixture-threads", coverage: "coverage for fixture-threads" },
    ]);
});

it("keeps the web Inbox visible and limits MCP refreshes before claiming sync work", async () => {
  const webInbox = await getSocialInbox(userId, { platform: "youtube" });
  expect(webInbox.items).toMatchObject([{ id: hiddenItem }]);
  expect(webInbox.accounts).toContainEqual(expect.objectContaining({ id: hiddenAccount }));
  const where = { accountId: hiddenAccount };
  const initial = await prisma.socialActivitySync.findUniqueOrThrow({ where });
  jest.mocked(listSocialPostComments).mockResolvedValue({ ok: true, data: { data: [] } });
  jest.mocked(listSocialPostQuotes).mockResolvedValue({ ok: true, data: { data: [] } });
  const skipped = await callTool("refresh_inbox", { platform: "youtube" }, token);
  expect(skipped.isError).toBe(true);
  expect(JSON.stringify(skipped.content)).toContain("Google");
  expect(listSocialPostComments).not.toHaveBeenCalled();
  for (const args of [{ reset: true }, { platforms: ["youtube", "threads"], reset: true }]) {
    const refreshed = await callTool("refresh_inbox", args, token);
    expect(refreshed.structuredContent.accounts).toMatchObject([{ accountId: "fixture-threads" }]);
  }
  expect(listSocialPostComments).toHaveBeenCalled();
  for (const mock of [jest.mocked(listSocialPostComments), jest.mocked(listSocialPostQuotes)]) {
    for (const [account] of mock.mock.calls) expect(account.accountId).toBe("fixture-threads");
  }
  expect(await prisma.socialActivitySync.findUniqueOrThrow({ where })).toEqual(initial);
});

it("blocks direct YouTube actions before writing or dispatching and delivers a Threads reply once", async () => {
  const reply = { body: "Local fixture response", idempotencyKey: "fixture-reply-key" };
  expect(await callTool("reply_to_inbox_item", { ...reply, itemId: hiddenItem }, token)).toMatchObject({
    isError: true,
    _meta: { "simplepost/error": { code: "YOUTUBE_NOT_SUPPORTED" } },
  });
  expect(await callTool("like_inbox_item", { itemId: hiddenItem }, token)).toMatchObject({
    isError: true,
    _meta: { "simplepost/error": { code: "YOUTUBE_NOT_SUPPORTED" } },
  });
  expect(replyToSocialComment).not.toHaveBeenCalled();
  expect(likeSocialItem).not.toHaveBeenCalled();
  expect(await prisma.socialActivityReply.count({ where: { accountId: hiddenAccount } })).toBe(0);
  expect(await prisma.socialActivityItem.findUniqueOrThrow({ where: { id: hiddenItem } })).toMatchObject({
    likeAttemptAt: null,
    liked: false,
  });
  jest
    .mocked(replyToSocialComment)
    .mockResolvedValue({ ok: true, data: { nativeId: "102", createdAt: new Date().toISOString() } });
  const args = { ...reply, itemId: "fixture-thread-reply" };
  jest
    .mocked(listSocialPostComments)
    .mockReset()
    .mockResolvedValueOnce({ ok: true, data: { data: [] } })
    .mockResolvedValueOnce({
      ok: true,
      data: {
        data: [
          {
            nativeId: "101",
            nativePostId: "100",
            parentNativeId: "100",
            body: args.itemId,
            canReply: true,
            isOwnedByMe: false,
          },
        ],
      },
    });
  const missing = await callTool("reply_to_inbox_item", args, token);
  expect(missing.isError).toBe(true);
  expect(replyToSocialComment).not.toHaveBeenCalled();
  const sent = await callTool("reply_to_inbox_item", args, token);
  expect(sent.structuredContent).toMatchObject({ status: "sent" });
  const retried = await callTool("reply_to_inbox_item", args, token);
  expect(retried.structuredContent).toEqual(sent.structuredContent);
  expect(listSocialPostComments).toHaveBeenCalledTimes(2);
  expect(replyToSocialComment).toHaveBeenCalledTimes(1);
  expect(replyToSocialComment).toHaveBeenCalledWith(
    expect.objectContaining({ account: expect.objectContaining({ platform: "threads" }), text: reply.body }),
  );
});

it.each([{ platform: "youtube" }, { platforms: ["youtube"] }, { accountId: hiddenAccount }])(
  "explains YouTube-only Inbox requests without disclosing data",
  async (args) => {
    const result = await callTool("list_inbox_items", args, readToken);
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("Google");
    expect(JSON.stringify(result)).not.toContain(hiddenAccount);
  },
);
