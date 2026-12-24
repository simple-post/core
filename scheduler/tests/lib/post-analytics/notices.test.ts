import { analyticsAccountReadiness, THREADS_ANALYTICS_APP_NOTICE } from "@/lib/post-analytics/permissions";
import { getAnalyticsSummary, getPostAnalyticsView } from "@/lib/post-analytics/query";
import { prisma } from "@/lib/prisma";

jest.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: { findMany: jest.fn() },
    post: { findFirst: async () => ({ id: "post" }) },
    postAnalytics: { findMany: jest.fn() },
    postAnalyticsSnapshot: { findMany: async () => [] },
    accountAnalyticsSnapshot: { findMany: async () => [] },
  },
}));
jest.mock("@/lib/post-analytics/service", () => ({ metricsFromColumns: () => ({}) }));
jest.mock("@/lib/security/connected-account-secrets", () => ({ decryptTokenMetadata: () => null }));

const originalEnv = process.env;
afterEach(() => {
  process.env = originalEnv;
});

async function notices(platform: string, scope: string, message: string) {
  jest.mocked(prisma.connectedAccount.findMany).mockResolvedValue([{ id: "account", platform, scope }] as never);
  jest.mocked(prisma.postAnalytics.findMany).mockResolvedValue([
    {
      id: "analytics",
      postId: "post",
      accountId: "account",
      platform,
      publishedAt: new Date(),
      status: "missing_permission",
      message,
      fetchedAt: null,
      nextRefreshAt: new Date(),
    },
  ] as never);
  const summary = await getAnalyticsSummary("user", { compare: false, topLimit: 0 });
  const post = await getPostAnalyticsView("user", "post");
  return [summary.notices[0], post?.accounts[0]];
}

it.each([true, false])(
  "uses current TikTok permission instructions after the setting changes (enabled=%s)",
  async (enabled) => {
    const account = { platform: "tiktok", scope: "video.publish,user.info.basic" };
    process.env = { ...originalEnv, OAUTH_ANALYTICS_SCOPES: enabled ? "" : "tiktok" };
    const cached = analyticsAccountReadiness(account).message;
    process.env.OAUTH_ANALYTICS_SCOPES = enabled ? "facebook,instagram,threads,tiktok" : "";
    for (const notice of await notices(account.platform, account.scope, cached)) {
      expect(notice).toMatchObject({
        message: expect.stringContaining(enabled ? "Reconnect this account" : "not enabled"),
        reconnectRecommended: enabled,
      });
    }
  },
);

it("preserves a provider denial when the stored scopes look valid", async () => {
  for (const notice of await notices("tiktok", "video.list,user.info.stats", "TikTok declined this request.")) {
    expect(notice?.message).toBe("TikTok declined this request.");
  }
});

it("keeps app-level Threads failures separate from reconnectable grants", async () => {
  for (const notice of await notices(
    "threads",
    "threads_basic",
    "Application does not have permission for this action",
  )) {
    expect(notice).toMatchObject({ message: THREADS_ANALYTICS_APP_NOTICE, reconnectRecommended: false });
  }
});
