import { replyToSocialComment, searchSocialPosts } from "@simple-post/sdk";

import { prisma } from "@/lib/prisma";
import { refreshedAccount } from "@/lib/social/activity";
import { monitors, refreshMonitors } from "@/lib/social/monitors";
jest.mock("@/lib/billing/subscriptions", () => ({ assertActiveSubscription: jest.fn() }));
jest.mock("@/lib/feature-platforms", () => ({ scopedFeaturePlatforms: async () => ["x", "threads", "youtube"] }));
jest.mock("@/lib/features", () => ({ requireSocialInbox: jest.fn() }));
jest.mock("@/lib/social-monitor", () => ({ allowedPlatforms: async () => ["x", "threads", "youtube", "forem"] }));
jest.mock("@/lib/social/activity", () => ({ refreshedAccount: jest.fn(), socialAccount: jest.fn() }));
jest.mock("@simple-post/sdk", () => ({
  searchSocialPosts: jest.fn(),
  replyToSocialComment: jest.fn(),
  socialSearchQuery: (_: string, q: string) => q,
}));
jest.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: { findMany: jest.fn() },
    socialSearchWindow: { deleteMany: jest.fn() },
    socialDiscovery: { deleteMany: jest.fn(), findMany: jest.fn(), findFirst: jest.fn(), updateMany: jest.fn() },
    socialMonitor: { findMany: jest.fn(), updateMany: jest.fn(), count: jest.fn(), upsert: jest.fn() },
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
