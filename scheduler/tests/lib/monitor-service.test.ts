import { lookupThreads, replyToSocialComment, searchSocialPosts } from "@simple-post/sdk";

import { recordFunnelEvent } from "@/lib/analytics/events";
import { prisma } from "@/lib/prisma";
import { refreshedAccount } from "@/lib/social/activity";
import { monitors, readThreads, refreshMonitors } from "@/lib/social/monitors";
jest.mock("@/lib/billing/subscriptions", () => ({ assertActiveSubscription: jest.fn() }));
jest.mock("@/lib/feature-platforms", () => ({
  platformGrantWhere: () => [],
  scopedFeaturePlatforms: async () => ["x", "threads", "youtube"],
}));
jest.mock("@/lib/features", () => ({ usersWithFeature: () => ({}), requireSocialInbox: jest.fn() }));
jest.mock("@/lib/engagement", () => ({
  engagementAccountWhere: () => ({}),
  requireEngagement: async () => ["x", "threads", "youtube", "forem", "facebook"],
}));
jest.mock("@/lib/social/activity", () => ({
  definitelyFailed: () => true,
  refreshedAccount: jest.fn(),
  socialAccount: jest.fn(),
}));
jest.mock("@/lib/analytics/events", () => ({ recordFunnelEvent: jest.fn() }));
jest.mock("@simple-post/sdk", () => ({
  ...jest.requireActual("@simple-post/sdk"),
  lookupThreads: jest.fn(),
  searchSocialPosts: jest.fn(),
  replyToSocialComment: jest.fn(),
  socialSearchQuery: (_: string, q: string) => q,
}));
jest.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: jest.fn(),
    $transaction: jest.fn(),
    connectedAccount: { findMany: jest.fn() },
    socialSearchWindow: { deleteMany: jest.fn(), findUnique: jest.fn(), upsert: jest.fn() },
    socialDiscovery: { deleteMany: jest.fn(), findMany: jest.fn(), findFirst: jest.fn(), updateMany: jest.fn() },
    socialMonitor: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      updateMany: jest.fn(),
      count: jest.fn(),
      upsert: jest.fn(),
    },
  },
}));
const scope = { userId: "owner", actorId: "member", workspaceId: "team" };
const accountId = "connected";
function useAccount(platform: string) {
  const account = { id: accountId, platform };
  jest.mocked(prisma.connectedAccount.findMany).mockResolvedValue([account] as never);
  jest.mocked(refreshedAccount).mockResolvedValue(account as never);
}
beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(prisma.$transaction).mockImplementation(async (run) => run(prisma));
  useAccount("threads");
});
it("restricts external results to the workspace and intersection of grants", async () => {
  await monitors({ ...scope, external: true }, { action: "list" });
  expect(prisma.connectedAccount.findMany).toHaveBeenCalledWith(
    expect.objectContaining({ where: { userId: "owner", workspaceId: "team", platform: { in: ["x", "threads"] } } }),
  );
});
it("preserves ranking for saved searches", async () => {
  await monitors(scope, { accountId, action: "save", query: "example", top: true });
  expect(prisma.socialMonitor.upsert).toHaveBeenCalledWith(
    expect.objectContaining({
      create: expect.objectContaining({ top: true }),
      update: expect.objectContaining({ top: true }),
    }),
  );
});
it("blocks recurring and unconfirmed paid searches", async () => {
  useAccount("x");
  const input = { accountId, query: "test" };
  await expect(monitors(scope, { ...input, action: "save" })).rejects.toThrow("manual only");
  await expect(monitors(scope, { ...input, action: "search" })).rejects.toThrow("paid confirmation");
  await expect(monitors({ ...scope, background: true }, { ...input, action: "search", paid: true })).rejects.toThrow(
    "paid confirmation",
  );
  expect(searchSocialPosts).not.toHaveBeenCalled();
});
it("prevents concurrent duplicate replies before publishing", async () => {
  jest.mocked(prisma.socialDiscovery.findFirst).mockResolvedValue({ id: "match" } as never);
  jest.mocked(prisma.socialDiscovery.updateMany).mockResolvedValue({ count: 0 });
  await expect(monitors(scope, { action: "reply", id: "match", accountId, body: "test" })).rejects.toThrow(
    "already been attempted",
  );
  expect(replyToSocialComment).not.toHaveBeenCalled();
});
it("leaves a second query due when another worker claims the same profile", async () => {
  const row = {
    accountId,
    account: { ...scope, platform: "threads", platformAccountId: "123" },
    intervalMinutes: 60,
    nextCheckAt: new Date(),
  };
  jest.mocked(prisma.socialMonitor.findMany).mockResolvedValue([
    { ...row, id: "a" },
    { ...row, id: "b" },
  ] as never);
  jest.mocked(prisma.socialMonitor.updateMany).mockResolvedValue({ count: 0 });
  await refreshMonitors();
  expect(prisma.socialMonitor.updateMany).toHaveBeenCalledTimes(1);
  expect(searchSocialPosts).not.toHaveBeenCalled();
});

it("rejects long Threads replies before claiming delivery", async () => {
  jest.mocked(prisma.socialDiscovery.findFirst).mockResolvedValue({ id: "row" } as never);
  await expect(monitors(scope, { accountId, id: "row", action: "reply", body: "x".repeat(501) })).rejects.toThrow(
    "500",
  );
  expect(prisma.socialDiscovery.updateMany).not.toHaveBeenCalled();
});
it("releases a definitive rejection but keeps a lost receipt locked", async () => {
  jest.mocked(prisma.socialDiscovery.findFirst).mockResolvedValue({ id: "row" } as never);
  jest.mocked(prisma.socialDiscovery.updateMany).mockResolvedValue({ count: 1 });
  jest
    .mocked(replyToSocialComment)
    .mockResolvedValueOnce({ ok: false, error: { code: "invalid_request", message: "rejected" } })
    .mockRejectedValueOnce(new Error("network"));
  const input = { accountId, id: "row", action: "reply" as const, body: "test" };
  await expect(monitors(scope, input)).rejects.toThrow("rejected");
  expect(prisma.socialDiscovery.updateMany).toHaveBeenLastCalledWith(
    expect.objectContaining({ data: { replyStatus: null, replyBody: null } }),
  );
  await expect(monitors(scope, input)).rejects.toThrow("unconfirmed");
  expect(prisma.socialDiscovery.updateMany).toHaveBeenLastCalledWith(
    expect.objectContaining({ data: expect.objectContaining({ replyStatus: "unconfirmed" }) }),
  );
});
it("does not undo dismissal on seen", async () => {
  await monitors(scope, { accountId, id: "row", action: "seen" });
  expect(prisma.socialDiscovery.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { seen: true } }));
});

it("requires a scoped Threads account and fresh consent before public lookups", async () => {
  const input = { accountId, action: "profile" as const, username: "threads" };
  useAccount("x");
  await expect(readThreads(scope, input)).rejects.toThrow("unavailable");
  expect(refreshedAccount).not.toHaveBeenCalled();
  useAccount("threads");
  await expect(readThreads(scope, input)).rejects.toThrow("Reconnect");
  expect(lookupThreads).not.toHaveBeenCalled();
  jest.mocked(refreshedAccount).mockResolvedValue({
    platform: "threads",
    accessToken: "fixture",
    scope: "threads_basic,threads_profile_discovery",
  } as never);
  jest
    .mocked(lookupThreads)
    .mockResolvedValue({ found: false, after: null, reason: "not_found", requests: 1, postsChecked: 0 });
  await readThreads(scope, input);
  expect(lookupThreads).toHaveBeenCalledWith("fixture", input);
  expect(replyToSocialComment).not.toHaveBeenCalled();
});

it("measures lookup cost and outcome without storing links, IDs, authors or queries in event properties", async () => {
  jest
    .mocked(prisma.$queryRaw)
    .mockResolvedValue([
      { source: "monitor", postId: "12345", permalink: "https://threads.net/@alice/post/XyZ", author: "alice" },
    ]);
  const result = await readThreads(
    scope,
    { accountId, action: "resolve", permalink: "https://threads.com/@alice/post/XyZ", maxPages: 15 },
    "mcp",
  );
  expect(result).toMatchObject({ found: true, source: "monitor", requests: 0 });
  expect(refreshedAccount).not.toHaveBeenCalled();
  expect(recordFunnelEvent).toHaveBeenCalledWith(scope.actorId, "threads_lookup", {
    channel: "mcp",
    internalAccounts: "flag",
    properties: {
      method: "resolve",
      outcome: "succeeded",
      source: "monitor",
      maxPages: 15,
      requests: 0,
      postsChecked: 0,
      durationMs: expect.any(Number),
    },
  });
});

it("distinguishes empty Threads responses from local filtering without inferring access from the token", async () => {
  jest
    .mocked(searchSocialPosts)
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ nativeId: "123", url: "", publishedAt: "invalid" }] as never);
  const input = { accountId, action: "search" as const, query: "手機支架" };
  expect(await monitors(scope, input)).toMatchObject({
    results: [],
    searchInfo: { reason: "empty_provider_response", beforeApproval: "own_posts_only", searchType: "RECENT" },
  });
  expect(await monitors(scope, { ...input, top: true })).toMatchObject({
    results: [],
    searchInfo: { reason: "filtered_locally", searchType: "TOP" },
  });
});
