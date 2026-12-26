import { NextRequest } from "next/server";

import { getAccountAnalytics, getPostAnalytics } from "@simple-post/sdk";

import { GET as getRankedPosts } from "@/app/api/v1/analytics/posts/route";
import { POST as refreshRoute } from "@/app/api/v1/analytics/refresh/route";
import { GET as getSummary } from "@/app/api/v1/analytics/summary/route";
import { GET as getPostAnalyticsRoute } from "@/app/api/v1/posts/[id]/analytics/route";
import {
  getAccountAnalyticsTool,
  getAnalyticsSummaryTool,
  getPostAnalyticsTool,
  listPostAnalyticsTool,
} from "@/lib/mcp/tools/analytics";
import { requireAuth } from "@/lib/middleware/auth";
import { refreshConnectedAccountIfNeeded } from "@/lib/oauth/credential-health";
import { runBackgroundAnalyticsRefresh } from "@/lib/post-analytics/background";
import { startOfUtcDay } from "@/lib/post-analytics/config";
import { getAnalyticsSummary, listPostAnalytics } from "@/lib/post-analytics/query";
import {
  ensureAnalyticsRowsForUser,
  refreshAnalyticsForUser,
  refreshPostAnalytics,
} from "@/lib/post-analytics/service";
import { withAccountLock } from "@/lib/posting/account-lock";
import { prisma } from "@/lib/prisma";
import { encryptConnectedAccountSecrets } from "@/lib/security/connected-account-secrets";

// Real PostgreSQL, Prisma queries and refresh bookkeeping; only provider I/O
// (the SDK's analytics readers) is substituted.
jest.mock("@simple-post/sdk", () => ({
  ...jest.requireActual("@simple-post/sdk"),
  getPostAnalytics: jest.fn(),
  getAccountAnalytics: jest.fn(),
}));
jest.mock("@/lib/middleware/auth", () => {
  const authenticate = jest.fn();
  return { requireAuth: authenticate, requireReadAuth: authenticate };
});
jest.mock("@/lib/oauth/credential-health", () => {
  const actual = jest.requireActual("@/lib/oauth/credential-health");
  return { ...actual, refreshConnectedAccountIfNeeded: jest.fn(actual.refreshConnectedAccountIfNeeded) };
});
jest.mock("@/lib/post-analytics/access", () => ({
  ...jest.requireActual("@/lib/post-analytics/access"),
  canRefreshAnalytics: jest.fn().mockResolvedValue(true),
}));

const userId = "analytics-review";
const HOUR = 3_600_000;
const mockedPostAnalytics = jest.mocked(getPostAnalytics);
const mockedAccountAnalytics = jest.mocked(getAccountAnalytics);

async function createAccount(id: string, platform: string, scope: string | null = null) {
  await prisma.connectedAccount.create({
    data: {
      id,
      userId,
      platform,
      platformAccountId: `${id}-remote`,
      username: id,
      scope,
      ...encryptConnectedAccountSecrets({ accessToken: "token", refreshToken: null }),
    },
  });
}

async function createPost(
  id: string,
  publishedAt: Date,
  results: Record<string, { platform: string; postId: string }>,
) {
  await prisma.post.create({
    data: {
      id,
      userId,
      message: `Post ${id}`,
      status: "published",
      publishedAt,
      accounts: { connect: Object.keys(results).map((accountId) => ({ id: accountId })) },
      accountResults: Object.fromEntries(
        Object.entries(results).map(([accountId, result]) => [
          accountId,
          { accountId, ...result, success: true, completedAt: publishedAt.toISOString() },
        ]),
      ),
    },
  });
}

async function startXLookup({ platform, options, targets }: Parameters<typeof getPostAnalytics>[0]) {
  if (platform !== "x") return;
  const x = options?.x as { beforeAnalyticsRead?: (ids: string[]) => Promise<string[]> } | undefined;
  await x?.beforeAnalyticsRead?.(targets.map(({ postId }) => postId));
}

function respondWith(metrics: Record<string, Record<string, number>>) {
  mockedPostAnalytics.mockImplementation(async (call) => {
    await startXLookup(call);
    const { platform, targets } = call;
    return {
      platform,
      results: targets.map((target) => ({
        platform,
        postId: target.postId,
        status: metrics[target.postId] ? "ok" : "not_found",
        metrics: metrics[target.postId] ?? {},
        fetchedAt: new Date().toISOString(),
      })),
    };
  });
}

const request = (url: string) => new NextRequest(new URL(url, "http://localhost"));

/** The connected account a provider call was made for (`${accountId}-remote`). */
function remoteAccount(options: unknown): string | undefined {
  const [platformOptions] = Object.values(options as Record<string, { credentials?: Record<string, unknown> }>);
  const credentials = platformOptions?.credentials ?? {};
  return (credentials.did ?? credentials.userId) as string | undefined;
}

function postProviderCalls() {
  return mockedPostAnalytics.mock.calls.map(([call]) => ({
    platform: call.platform,
    account: remoteAccount(call.options),
    targets: call.targets.map((target) => target.postId),
  }));
}

const accountProviderCalls = () => mockedAccountAnalytics.mock.calls.map(([call]) => remoteAccount(call.options));

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Holds the user's X budget lock (as a refresh on another replica would) until released. */
async function holdXBudgetLock(): Promise<() => Promise<void>> {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let locked!: () => void;
  const lockTaken = new Promise<void>((resolve) => (locked = resolve));
  const holder = prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`x-analytics-budget:${userId}`}, 0))::text`;
      locked();
      await released;
    },
    { timeout: 20_000 },
  );
  await lockTaken;
  return async () => {
    release();
    await holder;
  };
}

/** Fakes only the clock (Date); timers, PostgreSQL and the account lock keep running normally. */
function fakeClock(now: number) {
  jest.useFakeTimers({
    now,
    doNotFake: [
      "hrtime",
      "nextTick",
      "performance",
      "queueMicrotask",
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "requestIdleCallback",
      "cancelIdleCallback",
      "setImmediate",
      "clearImmediate",
      "setInterval",
      "clearInterval",
      "setTimeout",
      "clearTimeout",
    ],
  });
}

async function waitFor(condition: () => boolean, timeoutMs = 5000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > until) throw new Error("Timed out waiting for condition");
    await delay(10);
  }
}

/** Resolves "published" when publishing gets the account lock promptly, "blocked" otherwise. */
async function publishTo(accountId: string): Promise<"published" | "blocked"> {
  return Promise.race([
    withAccountLock(accountId, async () => "published" as const),
    delay(250).then(() => "blocked" as const),
  ]);
}

/**
 * Loads the refresh service as a separate scheduler replica would: its own
 * module instances, process-local locks and Prisma client, sharing only PostgreSQL.
 */
function loadReplica() {
  let replica!: {
    refreshAnalyticsForUser: typeof refreshAnalyticsForUser;
    getPostAnalytics: jest.MockedFunction<typeof getPostAnalytics>;
    prisma: typeof prisma;
  };
  jest.isolateModules(() => {
    /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires -- isolated module registry per replica. */
    replica = {
      refreshAnalyticsForUser: require("@/lib/post-analytics/service").refreshAnalyticsForUser,
      getPostAnalytics: require("@simple-post/sdk").getPostAnalytics,
      prisma: require("@/lib/prisma").prisma,
    };
    /* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires */
  });
  return replica;
}

beforeEach(async () => {
  jest.clearAllMocks();
  jest.mocked(requireAuth).mockResolvedValue({ user: { id: userId } } as never);
  delete process.env.X_ANALYTICS_DAILY_POST_READS;
  delete process.env.POST_ANALYTICS_BACKGROUND_PLATFORMS;
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.user.create({ data: { id: userId, name: "Analytics", email: "analytics@example.invalid" } });
  await prisma.userFeature.create({ data: { userId, feature: "POST_ANALYTICS" } });
  await createAccount("x1", "x");
  await createAccount("bsky1", "bluesky");
  await createAccount("tg1", "telegram");
  mockedAccountAnalytics.mockImplementation(async ({ platform }) => ({
    platform,
    status: "ok",
    metrics: { followers: 100 },
    fetchedAt: new Date().toISOString(),
  }));
});

afterAll(async () => {
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});

describe("post analytics", () => {
  it("reads, caches and snapshots analytics when a post is opened", async () => {
    const publishedAt = new Date(Date.now() - 2 * HOUR);
    await createPost("p1", publishedAt, {
      x1: { platform: "x", postId: "111" },
      bsky1: { platform: "bluesky", postId: "at://did/app.bsky.feed.post/1" },
      tg1: { platform: "telegram", postId: "5" },
    });
    respondWith({
      "111": { views: 500, likes: 10, comments: 2 },
      "at://did/app.bsky.feed.post/1": { likes: 5, shares: 1 },
    });

    const response = await getPostAnalyticsRoute(request("/api/v1/posts/p1/analytics"), {
      params: Promise.resolve({ id: "p1" }),
    });
    const { analytics } = await response.json();

    expect(response.status).toBe(200);
    expect(mockedPostAnalytics).toHaveBeenCalledTimes(2);
    expect(analytics.totals).toEqual({
      metrics: { views: 500, likes: 15, comments: 2, shares: 1 },
      engagements: 18,
      engagementRate: 0.024,
    });
    const telegram = analytics.accounts.find((account: { platform: string }) => account.platform === "telegram");
    expect(telegram).toEqual(expect.objectContaining({ status: "unsupported", isStale: false }));
    expect(await prisma.postAnalyticsSnapshot.count({ where: { userId } })).toBe(2);

    // Within the freshness window the cache answers without provider requests.
    mockedPostAnalytics.mockClear();
    await getPostAnalyticsRoute(request("/api/v1/posts/p1/analytics"), { params: Promise.resolve({ id: "p1" }) });
    expect(mockedPostAnalytics).not.toHaveBeenCalled();

    // A forced refresh right after a read is held back by the two-minute floor.
    await getPostAnalyticsRoute(request("/api/v1/posts/p1/analytics?refresh=force"), {
      params: Promise.resolve({ id: "p1" }),
    });
    expect(mockedPostAnalytics).not.toHaveBeenCalled();
  });

  it("excludes cached YouTube analytics from public and MCP totals while honoring platform grants", async () => {
    await createAccount("youtube-1", "youtube");
    await createPost("mixed", new Date(Date.now() - HOUR), {
      x1: { platform: "x", postId: "x-video" },
      "youtube-1": { platform: "youtube", postId: "youtube-video" },
    });
    respondWith({ "x-video": { views: 10 }, "youtube-video": { views: 900 } });
    await refreshAnalyticsForUser(userId, { postIds: ["mixed"] });
    const webSummary = await getAnalyticsSummary(userId);
    expect(webSummary.totals.metrics.views).toBe(910);

    jest.mocked(requireAuth).mockResolvedValueOnce({ user: { id: userId }, session: { token: "api_key" } } as never);
    const denied = await refreshRoute(
      new NextRequest("https://example.com/api/v1/analytics/refresh", {
        method: "POST",
        body: JSON.stringify({ accountIds: ["youtube-1"] }),
      }),
    );
    expect(denied.status).toBe(403);
    expect(await denied.text()).toContain("YOUTUBE_NOT_SUPPORTED");
    const publicResponse = await getSummary(request("/api/v1/analytics/summary?refresh=none"));
    const { summary: publicSummary } = await publicResponse.json();
    expect(publicSummary.totals.metrics.views).toBe(10);
    const postResponse = await getPostAnalyticsRoute(request("/api/v1/posts/mixed/analytics?refresh=none"), {
      params: Promise.resolve({ id: "mixed" }),
    });
    const { analytics } = await postResponse.json();
    expect(analytics.accounts.map((account: { platform: string }) => account.platform)).toEqual(["x"]);
    expect(analytics.history.every((point: { metrics: { views: number } }) => point.metrics.views === 10)).toBe(true);
    const mcp = await getPostAnalyticsTool(userId, { postIds: ["mixed"], refresh: "none" });
    expect(mcp.result.posts[0].totals.metrics.views).toBe(10);
    expect(mcp.text).toContain("/analytics?platform=youtube");
    const accountAnalytics = await getAccountAnalyticsTool(userId, { refresh: "none" });
    expect(accountAnalytics.result.accounts.map(({ platform }) => platform)).not.toContain("youtube");

    await prisma.userFeature.update({
      where: { userId_feature: { userId, feature: "POST_ANALYTICS" } },
      data: { restrictPlatforms: true, platforms: ["bluesky"] },
    });
    const restricted = await getSummary(request("/api/v1/analytics/summary?refresh=force&platform=x"));
    const { summary: restrictedSummary } = await restricted.json();
    expect(restrictedSummary).toMatchObject({ totals: { posts: 0 }, platforms: ["bluesky"] });
    mockedPostAnalytics.mockClear();
    await refreshAnalyticsForUser(userId, { platforms: ["x"], force: true });
    expect(mockedPostAnalytics).not.toHaveBeenCalled();
  });

  it("keeps previous numbers when a later read fails", async () => {
    await createPost("p2", new Date(Date.now() - HOUR), { x1: { platform: "x", postId: "222" } });
    respondWith({ "222": { views: 40, likes: 4 } });
    await refreshAnalyticsForUser(userId, { postIds: ["p2"] });

    await prisma.postAnalytics.updateMany({ where: { postId: "p2" }, data: { nextRefreshAt: new Date(0) } });
    mockedPostAnalytics.mockImplementation(async ({ platform, targets }) => ({
      platform,
      results: targets.map((target) => ({
        platform,
        postId: target.postId,
        status: "rate_limited" as const,
        metrics: {},
        message: "slow down",
        fetchedAt: new Date().toISOString(),
      })),
    }));
    await refreshAnalyticsForUser(userId, { postIds: ["p2"] });

    const row = await prisma.postAnalytics.findFirstOrThrow({ where: { postId: "p2" } });
    expect(row).toEqual(expect.objectContaining({ status: "rate_limited", views: 40, likes: 4, failureCount: 1 }));
    expect(row.nextRefreshAt.getTime()).toBeGreaterThan(Date.now() + 20 * 60_000);
  });

  it("caps distinct X post reads per user per day", async () => {
    process.env.X_ANALYTICS_DAILY_POST_READS = "1";
    await createPost("p3", new Date(Date.now() - HOUR), { x1: { platform: "x", postId: "333" } });
    await createPost("p4", new Date(Date.now() - HOUR), { x1: { platform: "x", postId: "444" } });
    respondWith({ "333": { likes: 1 }, "444": { likes: 2 } });

    await refreshAnalyticsForUser(userId, { postIds: ["p3", "p4"] });

    expect(mockedPostAnalytics).toHaveBeenCalledTimes(1);
    expect(mockedPostAnalytics.mock.calls[0][0].targets).toHaveLength(1);
    const deferred = await prisma.postAnalytics.findFirstOrThrow({ where: { userId, status: "pending" } });
    expect(deferred.message).toContain("daily X analytics limit");
    expect(deferred.nextRefreshAt.getTime()).toBeGreaterThan(Date.now());
  });

  it("filters before ranking and computes a weekday/hour per account", async () => {
    const time = new Date(Date.now() - 24 * HOUR);
    for (const [id, name] of ["first", "second"].entries()) {
      await createPost(name, new Date(time.getTime() - id * 7 * 24 * HOUR), {
        x1: { platform: "x", postId: String(800 + id) },
        bsky1: { platform: "bluesky", postId: "at://did/app.bsky.feed.post/" + id },
      });
    }
    respondWith({
      "800": { likes: 10 },
      "801": { likes: 8 },
      "at://did/app.bsky.feed.post/0": { likes: 1 },
      "at://did/app.bsky.feed.post/1": { likes: 3 },
    });
    await refreshAnalyticsForUser(userId, { accounts: false });
    const filters = { period: "last_30d", metric: "likes", minimum: 5, postType: "text", timeZone: "UTC" } as const;
    const summary = await getAnalyticsSummary(userId, filters);
    expect(summary.totals.publications).toBe(2);
    expect(summary.byAccount.find((a) => a.accountId === "x1")?.bestTime).toMatchObject({
      posts: 2,
      hour: time.getUTCHours(),
      averageEngagements: 9,
    });
    expect(summary.byAccount.find((a) => a.accountId === "bsky1")?.bestTime).toMatchObject({
      posts: 2,
      averageEngagements: 2,
    });
    expect(summary.coverage).toMatchObject({ publications: 4, withData: 4 });
    expect(summary.bestTimes.bySlot.find((slot) => slot.posts)).toMatchObject({ posts: 2, averageEngagements: 11 });
    await createPost("pending", time, { x1: { platform: "x", postId: "900" } });
    await ensureAnalyticsRowsForUser(userId, { postIds: ["pending"] });
    const pending = await getAnalyticsSummary(userId, filters);
    expect(pending.coverage).toMatchObject({ pending: 1, publications: 5, withData: 4 });
    await prisma.postAnalytics.updateMany({ where: { postId: "pending" }, data: { status: "credentials_error" } });
    const failed = await getAnalyticsSummary(userId, filters);
    expect(failed.coverage.unavailable).toBe(1);
    expect(failed.notices.map((notice) => notice.accountId)).toContain("x1");
    const page = await listPostAnalytics(userId, { ...filters, limit: 1 });
    expect(page.pagination.total).toBe(2);
    expect(page.posts[0].platforms).toEqual(["x"]);
    const videos = await listPostAnalytics(userId, { ...filters, postType: "video" });
    expect(videos.pagination.total).toBe(0);
  });

  it("summarizes a period with comparison, platforms, timeline, top posts and followers", async () => {
    const now = Date.now();
    await createPost("recent", new Date(now - 2 * 24 * HOUR), {
      x1: { platform: "x", postId: "501" },
      bsky1: { platform: "bluesky", postId: "at://did/app.bsky.feed.post/5" },
    });
    await createPost("older", new Date(now - 10 * 24 * HOUR), { x1: { platform: "x", postId: "502" } });
    respondWith({
      "501": { views: 1000, likes: 50 },
      "at://did/app.bsky.feed.post/5": { likes: 20, comments: 5 },
      "502": { views: 200, likes: 4 },
    });
    await refreshAnalyticsForUser(userId, { since: new Date(now - 30 * 24 * HOUR) });

    const response = await getSummary(request("/api/v1/analytics/summary?period=last_7d&timeZone=Europe/Berlin"));
    const { summary } = await response.json();

    expect(summary.totals).toEqual(
      expect.objectContaining({
        posts: 1,
        publications: 2,
        engagements: 75,
        metrics: { views: 1000, likes: 70, comments: 5 },
      }),
    );
    expect(summary.previous).toEqual(expect.objectContaining({ posts: 1, engagements: 4 }));
    expect(summary.change.engagements).toBeCloseTo(17.75);
    expect(summary.byPlatform.map((entry: { platform: string }) => entry.platform)).toEqual(["x", "bluesky"]);
    expect(summary.timeline).toHaveLength(8);
    expect(summary.bestTimes.bySlot).toHaveLength(168);
    expect(summary.bestTimes.bySlot.filter((slot: { posts: number }) => slot.posts > 0)).toEqual([
      expect.objectContaining({ posts: 1, averageEngagements: 75 }),
    ]);
    expect(summary.timeline.reduce((sum: number, bucket: { posts: number }) => sum + bucket.posts, 0)).toBe(1);
    expect(summary.topPosts[0]).toEqual(expect.objectContaining({ postId: "recent", engagements: 75 }));
    expect(summary.followers).toEqual(
      expect.arrayContaining([expect.objectContaining({ accountId: "x1", current: 100 })]),
    );
    expect(summary.notices).toEqual(
      expect.arrayContaining([expect.objectContaining({ accountId: "tg1", reconnectRecommended: false })]),
    );

    const list = await listPostAnalytics(userId, { period: "last_30d", sortBy: "views" });
    expect(list.posts.map((post) => post.postId)).toEqual(["recent", "older"]);
  });

  it("reports a Threads app restriction without asking the account to reconnect again", async () => {
    await createAccount("threads1", "threads", "threads_basic threads_manage_insights");
    await createPost("threads-post", new Date(Date.now() - HOUR), {
      threads1: { platform: "threads", postId: "601" },
    });
    mockedPostAnalytics.mockImplementation(async ({ platform, targets }) => ({
      platform,
      results: targets.map((target) => ({
        platform,
        postId: target.postId,
        status: "missing_permission",
        metrics: {},
        message:
          "Threads did not grant permission to read analytics: Application does not have permission for this action Reconnect the account to approve the analytics permission.",
        fetchedAt: new Date().toISOString(),
      })),
    }));
    await refreshAnalyticsForUser(userId, { postIds: ["threads-post"] });

    const summary = await getAnalyticsSummary(userId, { period: "last_7d", platforms: ["threads"] });
    expect(summary.notices).toEqual([
      expect.objectContaining({
        platform: "threads",
        reconnectRecommended: false,
        message: expect.stringContaining("app level"),
      }),
    ]);
  });

  it("reports metrics gained during a period from snapshots", async () => {
    const now = Date.now();
    await createPost("evergreen", new Date(now - 40 * 24 * HOUR), { bsky1: { platform: "bluesky", postId: "at://e" } });
    respondWith({ "at://e": { likes: 10 } });
    await refreshAnalyticsForUser(userId, { postIds: ["evergreen"] });
    const row = await prisma.postAnalytics.findFirstOrThrow({ where: { postId: "evergreen" } });
    await prisma.postAnalyticsSnapshot.updateMany({
      where: { analyticsId: row.id },
      data: { capturedAt: new Date(now - 3 * 24 * HOUR) },
    });
    await prisma.postAnalyticsSnapshot.create({
      data: { analyticsId: row.id, userId, capturedAt: new Date(now - HOUR), likes: 16, engagements: 16 },
    });

    const activity = await getAnalyticsSummary(userId, { period: "last_24h", mode: "activity" });
    expect(activity.totals).toEqual(expect.objectContaining({ engagements: 6, metrics: { likes: 6 } }));
    expect(activity.topPosts[0]).toEqual(expect.objectContaining({ postId: "evergreen", engagements: 6 }));

    const filtered = await getAnalyticsSummary(userId, {
      mode: "activity",
      period: "custom",
      from: new Date(now - HOUR / 2).toISOString(),
      to: new Date(now + HOUR / 2).toISOString(),
      metric: "likes",
      minimum: 7,
    });
    expect(filtered.previous?.publications).toBe(0);
    expect(filtered.coverage.publications).toBe(0); // No activity in the current window.
    expect(activity.coverage.publications).toBe(1);
    const published = await getAnalyticsSummary(userId, { period: "last_24h" });
    expect(published.totals.posts).toBe(0);
  });

  it("refreshes in the background without reading X", async () => {
    await createPost("bg", new Date(Date.now() - HOUR), {
      x1: { platform: "x", postId: "601" },
      bsky1: { platform: "bluesky", postId: "at://bg" },
    });
    respondWith({ "601": { likes: 1 }, "at://bg": { likes: 2 } });

    const result = await runBackgroundAnalyticsRefresh();

    expect(mockedAccountAnalytics.mock.calls.map(([call]) => call.platform)).not.toContain("x");
    expect(result.seededPosts).toBeGreaterThanOrEqual(1);
    expect(mockedPostAnalytics.mock.calls.map(([call]) => call.platform)).toEqual(["bluesky"]);
    expect(await prisma.postAnalytics.findFirstOrThrow({ where: { postId: "bg", platform: "x" } })).toEqual(
      expect.objectContaining({ status: "pending" }),
    );
  });

  it("keeps ungranted users out of reads, fresh collection and existing background work", async () => {
    const other = "analytics-disabled-review";
    await prisma.user.create({ data: { id: other, email: "disabled@example.invalid", name: "Disabled" } });
    try {
      await createPost("eligible", new Date(), { bsky1: { platform: "bluesky", postId: "eligible-remote" } });
      await createPost("old-row", new Date(), { x1: { platform: "x", postId: "old-remote" } });
      await ensureAnalyticsRowsForUser(userId, { postIds: ["old-row"] });
      await prisma.postAnalytics.updateMany({ where: { postId: "old-row" }, data: { userId: other } });
      await prisma.connectedAccount.update({ where: { id: "x1" }, data: { userId: other } });
      await prisma.post.update({ where: { id: "old-row" }, data: { userId: other } });
      await createPost("unseeded", new Date(), { x1: { platform: "x", postId: "unseeded-remote" } });
      await prisma.post.update({ where: { id: "unseeded" }, data: { userId: other } });
      jest.mocked(requireAuth).mockResolvedValue({ user: { id: other } } as never);
      const denied = await getPostAnalyticsRoute(request("/api/v1/posts/unseeded/analytics"), {
        params: Promise.resolve({ id: "unseeded" }),
      });
      expect(denied.status).toBe(403);
      await expect(getAccountAnalyticsTool(other, { refresh: "auto" })).rejects.toThrow();
      process.env.POST_ANALYTICS_BACKGROUND_PLATFORMS = "all";
      respondWith({ "eligible-remote": { likes: 1 } });
      await runBackgroundAnalyticsRefresh();
      expect(mockedPostAnalytics.mock.calls.map(([call]) => call.platform)).toEqual(["bluesky"]);
      expect(mockedAccountAnalytics.mock.calls.map(([call]) => call.platform)).not.toContain("x");
      expect(await prisma.postAnalytics.count({ where: { postId: "unseeded" } })).toBe(0);
      expect(await prisma.postAnalyticsSnapshot.count({ where: { userId: other } })).toBe(0);
      expect(await prisma.accountAnalyticsSnapshot.count({ where: { userId: other } })).toBe(0);
    } finally {
      await prisma.user.delete({ where: { id: other } });
    }
  });

  it("answers MCP analytics questions with structured data and readable text", async () => {
    const now = Date.now();
    await createPost("m1", new Date(now - 3 * HOUR), {
      x1: { platform: "x", postId: "701" },
      bsky1: { platform: "bluesky", postId: "at://m1" },
    });
    await createPost("m2", new Date(now - 30 * HOUR), { bsky1: { platform: "bluesky", postId: "at://m2" } });
    respondWith({ "701": { views: 900, likes: 30, comments: 3 }, "at://m1": { likes: 12 }, "at://m2": { likes: 50 } });

    const summary = await getAnalyticsSummaryTool(userId, {
      period: "last_7d",
      timeZone: "UTC",
      mode: "published",
      compare: true,
      topLimit: 5,
      topSortBy: "engagements",
      refresh: "auto",
    });
    expect(summary.result.summary.totals.posts).toBe(2);
    expect(summary.text).toContain("Analytics for the last 7 days");
    expect(summary.text).toContain("Views: 900");
    expect(summary.text).toContain("Bluesky: 2 posts");
    expect(summary.text).toContain("[postId m2]");
    const selected = await getAnalyticsSummaryTool(userId, {
      period: "last_7d",
      accountIds: ["x1"],
      mode: "published",
      compare: false,
      topLimit: 5,
      topSortBy: "engagements",
      refresh: "none",
    });
    expect(selected.result.summary.byAccount.map((row) => row.accountId)).toEqual(["x1"]);
    expect(selected.app.accountChoices?.map((row) => row.accountId)).toContain("bsky1");
    expect(selected.app.accountInsights).toMatchObject([{ accountId: "x1" }]);

    const ranked = await listPostAnalyticsTool(userId, {
      period: "last_7d",
      mode: "published",
      sortBy: "likes",
      order: "asc",
      limit: 10,
      page: 1,
      refresh: "none",
    });
    expect(ranked.result.posts.map((post) => post.postId)).toEqual(["m1", "m2"]);
    expect(ranked.text).toContain("lowest first");

    const post = await getPostAnalyticsTool(userId, { postIds: ["m1", "missing"], refresh: "none" });
    expect(post.result.notFound).toEqual(["missing"]);
    expect(post.text).toContain("X (Twitter) @x1: views 900, likes 30, comments 3");
    expect(post.text).toContain("Bluesky @bsky1: likes 12");

    const accounts = await getAccountAnalyticsTool(userId, { refresh: "auto" });
    expect(accounts.text).toContain("followers 100");
    expect(accounts.text).toContain("Telegram @tg1");
    expect(accounts.text).toContain("post analytics unavailable");
  });

  it("adds rows for accounts that succeed on a retry", async () => {
    const publishedAt = new Date(Date.now() - HOUR);
    await createPost("retry", publishedAt, { x1: { platform: "x", postId: "801" } });
    await prisma.post.update({ where: { id: "retry" }, data: { accounts: { connect: { id: "bsky1" } } } });
    await ensureAnalyticsRowsForUser(userId, { since: new Date(Date.now() - 24 * HOUR) });
    expect(await prisma.postAnalytics.count({ where: { postId: "retry" } })).toBe(1);

    const post = await prisma.post.findUniqueOrThrow({ where: { id: "retry" } });
    await prisma.post.update({
      where: { id: "retry" },
      data: {
        accountResults: {
          ...(post.accountResults as object),
          bsky1: {
            accountId: "bsky1",
            platform: "bluesky",
            postId: "at://retry",
            success: true,
            completedAt: new Date().toISOString(),
          },
        },
      },
    });
    await ensureAnalyticsRowsForUser(userId, { since: new Date(Date.now() - 24 * HOUR) });
    expect(await prisma.postAnalytics.count({ where: { postId: "retry" } })).toBe(2);
  });

  it("keeps a resolved TikTok video id when the post is opened again", async () => {
    await createAccount("tt1", "tiktok");
    await createPost("tt", new Date(Date.now() - HOUR), { tt1: { platform: "tiktok", postId: "v_pub_abc" } });
    mockedPostAnalytics.mockImplementation(async ({ platform, targets }) => ({
      platform,
      results: targets.map((target) => ({
        platform,
        postId: target.postId,
        status: "ok" as const,
        metrics: { views: 10 },
        resolvedPostId: target.postId === "v_pub_abc" ? "7300" : undefined,
        fetchedAt: new Date().toISOString(),
      })),
    }));
    await refreshAnalyticsForUser(userId, { postIds: ["tt"] });
    await ensureAnalyticsRowsForUser(userId, { postIds: ["tt"] });
    expect(await prisma.postAnalytics.findFirstOrThrow({ where: { postId: "tt" } })).toEqual(
      expect.objectContaining({ platformPostId: "7300", sourcePostId: "v_pub_abc", status: "ok" }),
    );
  });

  it("accumulates snapshots across intervals instead of moving one forward", async () => {
    await createPost("snap", new Date(Date.now() - 2 * HOUR), { bsky1: { platform: "bluesky", postId: "at://snap" } });
    respondWith({ "at://snap": { likes: 1 } });
    await refreshAnalyticsForUser(userId, { postIds: ["snap"] });
    const row = await prisma.postAnalytics.findFirstOrThrow({ where: { postId: "snap" } });
    // Pretend the first reading happened in the previous hour bucket.
    await prisma.postAnalyticsSnapshot.updateMany({
      where: { analyticsId: row.id },
      data: { capturedAt: new Date(Math.floor(Date.now() / HOUR) * HOUR - 10 * 60_000) },
    });
    await prisma.postAnalytics.update({
      where: { id: row.id },
      data: { nextRefreshAt: new Date(0), fetchedAt: new Date(0) },
    });
    respondWith({ "at://snap": { likes: 3 } });
    await refreshAnalyticsForUser(userId, { postIds: ["snap"] });
    expect(await prisma.postAnalyticsSnapshot.count({ where: { analyticsId: row.id } })).toBe(2);
  });

  it("backs off rows whose account read throws", async () => {
    await createPost("boom", new Date(Date.now() - HOUR), { bsky1: { platform: "bluesky", postId: "at://boom" } });
    mockedPostAnalytics.mockRejectedValue(new Error("unexpected"));
    await refreshAnalyticsForUser(userId, { postIds: ["boom"] });
    const row = await prisma.postAnalytics.findFirstOrThrow({ where: { postId: "boom" } });
    expect(row).toEqual(expect.objectContaining({ status: "error", failureCount: 1, leaseToken: null }));
    expect(row.nextRefreshAt.getTime()).toBeGreaterThan(Date.now() + 10 * 60_000);
  });
  it("refreshes only the platforms and accounts a filtered report shows", async () => {
    await createAccount("bsky2", "bluesky");
    await createPost("mixed", new Date(Date.now() - 2 * HOUR), {
      x1: { platform: "x", postId: "901" },
      bsky1: { platform: "bluesky", postId: "at://mixed-1" },
      bsky2: { platform: "bluesky", postId: "at://mixed-2" },
    });
    respondWith({ "901": { likes: 1 }, "at://mixed-1": { likes: 2 }, "at://mixed-2": { likes: 3 } });
    const makeEverythingStale = async () => {
      jest.clearAllMocks();
      await prisma.postAnalytics.updateMany({
        where: { userId },
        data: { nextRefreshAt: new Date(0), fetchedAt: null },
      });
      await prisma.accountAnalyticsSnapshot.deleteMany({ where: { userId } });
    };

    // A Bluesky-only, single-account summary reads neither X nor the other Bluesky account.
    const summary = await getSummary(
      request("/api/v1/analytics/summary?period=last_7d&platform=bluesky&accountId=bsky1&refresh=auto"),
    );
    expect(summary.status).toBe(200);
    expect(postProviderCalls()).toEqual([{ platform: "bluesky", account: "bsky1-remote", targets: ["at://mixed-1"] }]);
    expect(accountProviderCalls()).toEqual(["bsky1-remote"]);

    // The account filter narrows a platform filter that would otherwise include X.
    await makeEverythingStale();
    const ranked = await getRankedPosts(
      request("/api/v1/analytics/posts?period=last_7d&platform=bluesky,x&accountId=bsky2&refresh=auto"),
    );
    expect(ranked.status).toBe(200);
    expect(postProviderCalls()).toEqual([{ platform: "bluesky", account: "bsky2-remote", targets: ["at://mixed-2"] }]);
    expect(accountProviderCalls()).toEqual([]);

    // MCP aggregate tools keep the account selection too.
    await makeEverythingStale();
    await getAnalyticsSummaryTool(userId, {
      period: "last_7d",
      mode: "published",
      compare: false,
      topLimit: 0,
      topSortBy: "engagements",
      refresh: "auto",
      accountIds: ["x1"],
    });
    expect(postProviderCalls()).toEqual([{ platform: "x", account: "x1-remote", targets: ["901"] }]);
    expect(accountProviderCalls()).toEqual(["x1-remote"]);

    await makeEverythingStale();
    await listPostAnalyticsTool(userId, {
      period: "last_7d",
      mode: "published",
      sortBy: "likes",
      order: "desc",
      limit: 10,
      page: 1,
      refresh: "auto",
      platforms: ["bluesky"],
      accountIds: ["bsky2", "x1"],
    });
    expect(postProviderCalls()).toEqual([{ platform: "bluesky", account: "bsky2-remote", targets: ["at://mixed-2"] }]);
  });

  it("bounds the background job and keeps slow provider calls out of the publishing lock", async () => {
    process.env.POST_ANALYTICS_BACKGROUND_PLATFORMS = "bluesky";
    await createPost("slow", new Date(Date.now() - HOUR), { bsky1: { platform: "bluesky", postId: "at://slow" } });
    let releaseProviders!: () => void;
    const providersReleased = new Promise<void>((resolve) => (releaseProviders = resolve));
    mockedPostAnalytics.mockImplementation(async ({ platform, targets }) => {
      await providersReleased;
      return {
        platform,
        results: targets.map((target) => ({
          platform,
          postId: target.postId,
          status: "ok" as const,
          metrics: { likes: 99 },
          fetchedAt: new Date().toISOString(),
        })),
      };
    });
    mockedAccountAnalytics.mockImplementation(async ({ platform }) => {
      await providersReleased;
      return { platform, status: "ok", metrics: { followers: 999 }, fetchedAt: new Date().toISOString() };
    });

    try {
      const started = Date.now();
      const job = runBackgroundAnalyticsRefresh({ budgetMs: 1200 });

      // A publish to the same account goes ahead while its post read hangs…
      await waitFor(() => mockedPostAnalytics.mock.calls.length > 0);
      expect(await publishTo("bsky1")).toBe("published");
      // …and while its follower lookup hangs.
      await waitFor(() => mockedAccountAnalytics.mock.calls.length > 0);
      expect(await publishTo("bsky1")).toBe("published");

      const result = await job;
      expect(Date.now() - started).toBeLessThan(2500);
      // The hanging requests are cancelled at the deadline.
      await waitFor(() => Boolean(mockedPostAnalytics.mock.calls[0][0].signal?.aborted), 500);
      await waitFor(() => Boolean(mockedAccountAnalytics.mock.calls[0][0].signal?.aborted), 500);
      expect(result.posts).toEqual(expect.objectContaining({ refreshed: 0, failed: 1 }));
      expect(result.accounts).toBe(0);
      const row = await prisma.postAnalytics.findFirstOrThrow({ where: { postId: "slow" } });
      expect(row).toEqual(expect.objectContaining({ status: "error", leaseToken: null, failureCount: 1 }));
      expect(row.message).toContain("took too long");
      expect(row.nextRefreshAt.getTime()).toBeGreaterThan(Date.now());
    } finally {
      releaseProviders();
    }

    // Late provider answers of abandoned calls are discarded.
    await delay(100);
    expect(await prisma.postAnalytics.findFirstOrThrow({ where: { postId: "slow" } })).toEqual(
      expect.objectContaining({ status: "error", likes: null }),
    );
    expect(await prisma.accountAnalyticsSnapshot.count({ where: { accountId: "bsky1" } })).toBe(0);
  });

  it("reserves X reads atomically across scheduler replicas", async () => {
    process.env.X_ANALYTICS_DAILY_POST_READS = "3";
    const postIds = Array.from({ length: 8 }, (_, index) => `xr${index}`);
    for (const [index, postId] of postIds.entries())
      await createPost(postId, new Date(Date.now() - HOUR), { x1: { platform: "x", postId: `x-${index}` } });
    await ensureAnalyticsRowsForUser(userId, { postIds });

    // Four replicas each refresh two different posts of the same user at once.
    const replicas = [0, 1, 2, 3].map(() => loadReplica());
    expect(new Set(replicas.map((replica) => replica.refreshAnalyticsForUser)).size).toBe(4);
    // The mocked provider module may be shared between registries; count each mock once.
    const providerMocks = [...new Set(replicas.map((replica) => replica.getPostAnalytics))];
    for (const providerMock of providerMocks) {
      providerMock.mockImplementation(async (call) => {
        await startXLookup(call);
        const { platform, targets } = call;
        return {
          platform,
          results: targets.map((target) => ({
            platform,
            postId: target.postId,
            status: "ok" as const,
            metrics: { likes: 1 },
            fetchedAt: new Date().toISOString(),
          })),
        };
      });
    }
    // Force the interleaving that overspends a budget checked outside a database lock:
    // every replica reads the remaining budget before any of them reserves. Counts made
    // inside a locking transaction use the transaction client and are not held back.
    let counted = 0;
    let releaseCounts!: () => void;
    const allCounted = new Promise<void>((resolve) => (releaseCounts = resolve));
    const countSpies = replicas.map((replica) => {
      const count = replica.prisma.postAnalytics.count.bind(replica.prisma.postAnalytics);
      return jest.spyOn(replica.prisma.postAnalytics, "count").mockImplementation((async (args: never) => {
        const result = await count(args);
        if (++counted >= replicas.length) releaseCounts();
        await Promise.race([allCounted, delay(3000)]);
        return result;
      }) as never);
    });
    try {
      await Promise.all(
        replicas.map((replica, index) =>
          replica.refreshAnalyticsForUser(userId, {
            postIds: postIds.slice(index * 2, index * 2 + 2),
            accounts: false,
          }),
        ),
      );
    } finally {
      for (const spy of countSpies) spy.mockRestore();
      await Promise.all(
        [...new Set(replicas.map((replica) => replica.prisma))]
          .filter((client) => client !== prisma)
          .map((client) => client.$disconnect()),
      );
    }

    const read = providerMocks.flatMap((providerMock) => providerMock.mock.calls.flatMap(([call]) => call.targets));
    expect(read).toHaveLength(3);
    expect(await prisma.postAnalytics.count({ where: { userId, status: "ok" } })).toBe(3);
    const deferred = await prisma.postAnalytics.findMany({ where: { userId, status: "pending" } });
    expect(deferred).toHaveLength(5);
    for (const row of deferred) expect(row.message).toContain("daily X analytics limit");
  });

  it("counts only reserved X reads, not rows another refresh has leased", async () => {
    process.env.X_ANALYTICS_DAILY_POST_READS = "1";
    await createAccount("x2", "x");
    await createPost("xa", new Date(Date.now() - HOUR), { x1: { platform: "x", postId: "701" } });
    await createPost("xb", new Date(Date.now() - HOUR), { x2: { platform: "x", postId: "702" } });
    await ensureAnalyticsRowsForUser(userId, { postIds: ["xa", "xb"] });
    // Both posts were read earlier today, but X did not bill those reads (missing permission).
    await prisma.postAnalytics.updateMany({
      where: { userId },
      data: { status: "missing_permission", fetchedAt: new Date(), nextRefreshAt: new Date(0) },
    });
    // Another refresh has leased x2's row and not reserved its read yet.
    await prisma.postAnalytics.updateMany({
      where: { postId: "xb" },
      data: { leaseToken: "other-refresh", leaseUntil: new Date(Date.now() + 60_000) },
    });
    respondWith({ "701": { likes: 7 } });

    await refreshAnalyticsForUser(userId, { postIds: ["xa"], accounts: false });

    expect(postProviderCalls()).toEqual([{ platform: "x", account: "x1-remote", targets: ["701"] }]);
    expect(await prisma.postAnalytics.findFirstOrThrow({ where: { postId: "xa" } })).toEqual(
      expect.objectContaining({ status: "ok", likes: 7 }),
    );

    // That read used the only remaining read of the day, so the other refresh has to wait.
    await prisma.postAnalytics.updateMany({ where: { postId: "xb" }, data: { leaseToken: null, leaseUntil: null } });
    jest.clearAllMocks();
    await refreshAnalyticsForUser(userId, { postIds: ["xb"], accounts: false });
    expect(mockedPostAnalytics).not.toHaveBeenCalled();
    const waiting = await prisma.postAnalytics.findFirstOrThrow({ where: { postId: "xb" } });
    expect(waiting.message).toContain("daily X analytics limit");
  });

  it("returns the X read budget when X does not bill a read", async () => {
    process.env.X_ANALYTICS_DAILY_POST_READS = "1";
    await createPost("xc", new Date(Date.now() - HOUR), { x1: { platform: "x", postId: "703" } });
    await createPost("xd", new Date(Date.now() - HOUR), { x1: { platform: "x", postId: "704" } });
    mockedPostAnalytics.mockImplementation(async ({ platform, targets }) => ({
      platform,
      results: targets.map((target) => ({
        platform,
        postId: target.postId,
        status: target.postId === "703" ? ("missing_permission" as const) : ("ok" as const),
        metrics: target.postId === "703" ? {} : { likes: 4 },
        fetchedAt: new Date().toISOString(),
      })),
    }));

    await refreshAnalyticsForUser(userId, { postIds: ["xc"], accounts: false });
    await refreshAnalyticsForUser(userId, { postIds: ["xd"], accounts: false });

    expect(postProviderCalls().map((call) => call.targets)).toEqual([["703"], ["704"]]);
    expect(await prisma.postAnalytics.findFirstOrThrow({ where: { postId: "xd" } })).toEqual(
      expect.objectContaining({ status: "ok", likes: 4 }),
    );
  });

  it("returns on time when seeding is slow and leaves the rest to the next run", async () => {
    process.env.POST_ANALYTICS_BACKGROUND_PLATFORMS = "bluesky";
    await createPost("seed-slow", new Date(Date.now() - HOUR), {
      bsky1: { platform: "bluesky", postId: "at://seed-slow" },
    });
    respondWith({ "at://seed-slow": { likes: 5 } });
    const findPosts = prisma.post.findMany.bind(prisma.post);
    const seedQuery = jest.spyOn(prisma.post, "findMany").mockImplementationOnce((async (args: never) => {
      await delay(1500);
      return findPosts(args);
    }) as never);

    try {
      const started = Date.now();
      const result = await runBackgroundAnalyticsRefresh({ budgetMs: 600 });
      expect(Date.now() - started).toBeLessThan(1000);
      expect(result).toEqual(expect.objectContaining({ timedOut: true, seededPosts: 0 }));

      // The seed finishes late and its rows are kept, but nothing reads a provider after the deadline.
      await waitFor(() => seedQuery.mock.results.length > 0);
      await seedQuery.mock.results[0].value;
      await delay(200);
    } finally {
      seedQuery.mockRestore();
    }
    expect(await prisma.postAnalytics.findFirstOrThrow({ where: { postId: "seed-slow" } })).toEqual(
      expect.objectContaining({ status: "pending", leaseToken: null }),
    );
    expect(mockedPostAnalytics).not.toHaveBeenCalled();
    expect(mockedAccountAnalytics).not.toHaveBeenCalled();

    const next = await runBackgroundAnalyticsRefresh();
    expect(next.posts.succeeded).toBe(1);
  });

  it("starts no provider call after a publish held the account past the deadline", async () => {
    process.env.POST_ANALYTICS_BACKGROUND_PLATFORMS = "bluesky,x";
    await createPost("held-read", new Date(Date.now() - HOUR), {
      bsky1: { platform: "bluesky", postId: "at://held-read" },
      x1: { platform: "x", postId: "705" },
    });
    respondWith({ "at://held-read": { likes: 3 }, "705": { likes: 3 } });
    let finishPublishing!: () => void;
    const publishFinished = new Promise<void>((resolve) => (finishPublishing = resolve));
    const publishes = ["bsky1", "x1"].map((accountId) => withAccountLock(accountId, () => publishFinished));

    try {
      const started = Date.now();
      await runBackgroundAnalyticsRefresh({ budgetMs: 800 });
      expect(Date.now() - started).toBeLessThan(1500);
    } finally {
      finishPublishing();
    }
    await Promise.all(publishes);
    await delay(200);

    // The reads queued behind the publishes were abandoned; they must not reach the platforms now,
    // not even for an OAuth refresh.
    expect(mockedPostAnalytics).not.toHaveBeenCalled();
    expect(mockedAccountAnalytics).not.toHaveBeenCalled();
    expect(refreshConnectedAccountIfNeeded).not.toHaveBeenCalled();
    // The X read never went out, so it does not count against the daily limit.
    expect(await prisma.postAnalytics.findFirstOrThrow({ where: { postId: "held-read", platform: "x" } })).toEqual(
      expect.objectContaining({ xReadReservedAt: null }),
    );
  });

  it("starts no OAuth refresh when reloading the account's secrets outlasts the deadline", async () => {
    await createPost("slow-secrets", new Date(Date.now() - HOUR), {
      bsky1: { platform: "bluesky", postId: "at://slow" },
    });
    await ensureAnalyticsRowsForUser(userId, { postIds: ["slow-secrets"] });
    const row = await prisma.postAnalytics.findFirstOrThrow({ where: { postId: "slow-secrets" } });
    fakeClock(Date.now());
    const deadline = Date.now() + 60_000;
    try {
      // The first lookup loads the account; the second reloads its secrets under the
      // account lock and only completes after the deadline.
      const findUnique = prisma.connectedAccount.findUnique.bind(prisma.connectedAccount);
      let lookups = 0;
      jest.spyOn(prisma.connectedAccount, "findUnique").mockImplementation(((args: never) => {
        lookups += 1;
        const result = findUnique(args);
        if (lookups === 2) jest.setSystemTime(deadline + 1);
        return result;
      }) as never);

      await refreshPostAnalytics({ rowIds: [row.id], deadline });

      expect(lookups).toBe(2);
      expect(refreshConnectedAccountIfNeeded).not.toHaveBeenCalled();
      expect(mockedPostAnalytics).not.toHaveBeenCalled();
    } finally {
      jest.restoreAllMocks();
      jest.useRealTimers();
    }
  });

  it("returns X budget for lookups that never start before the deadline", async () => {
    process.env.X_ANALYTICS_DAILY_POST_READS = "2";
    await createPost("x-started", new Date(Date.now() - HOUR), { x1: { platform: "x", postId: "851" } });
    await createPost("x-unsent", new Date(Date.now() - 40 * 24 * HOUR), { x1: { platform: "x", postId: "852" } });
    await createPost("x-after-timeout", new Date(Date.now() - HOUR), { x1: { platform: "x", postId: "853" } });
    await ensureAnalyticsRowsForUser(userId, { postIds: ["x-started", "x-unsent"] });
    const batch = await prisma.postAnalytics.findMany({ where: { userId }, select: { id: true } });

    let sent: string[] = [];
    mockedPostAnalytics.mockImplementationOnce(async ({ options, signal }) => {
      const gate = (options?.x as { beforeAnalyticsRead: (ids: string[]) => Promise<string[]> }).beforeAnalyticsRead;
      sent = await gate(["851"]);
      await new Promise<void>((resolve) => {
        if (signal?.aborted) resolve();
        else signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      signal?.throwIfAborted();
      return { platform: "x", results: [] };
    });

    await refreshPostAnalytics({ rowIds: batch.map(({ id }) => id), deadline: Date.now() + 750 });
    expect(sent).toEqual(["851"]);
    const started = await prisma.postAnalytics.findFirstOrThrow({ where: { postId: "x-started" } });
    const unsent = await prisma.postAnalytics.findFirstOrThrow({ where: { postId: "x-unsent" } });
    expect(started.xReadReservedAt).not.toBeNull();
    expect(unsent).toMatchObject({ xReadReservedAt: null, leaseToken: null });

    mockedPostAnalytics.mockClear();
    respondWith({ "853": { likes: 3 } });
    await refreshAnalyticsForUser(userId, { postIds: ["x-after-timeout"], accounts: false });
    expect(postProviderCalls().map(({ targets }) => targets)).toEqual([["853"]]);
  });

  it("keeps a retry's X reservation when an abandoned read answers late", async () => {
    process.env.X_ANALYTICS_DAILY_POST_READS = "1";
    await createPost("x-late", new Date(Date.now() - HOUR), { x1: { platform: "x", postId: "801" } });
    await createPost("x-next", new Date(Date.now() - HOUR), { x1: { platform: "x", postId: "802" } });
    await ensureAnalyticsRowsForUser(userId, { postIds: ["x-late", "x-next"] });
    respondWith({ "801": { likes: 8 }, "802": { likes: 9 } });
    let answerLate!: () => void;
    const lateAnswer = new Promise<void>((resolve) => (answerLate = resolve));
    mockedPostAnalytics.mockImplementationOnce(async (call) => {
      await startXLookup(call);
      const { platform, targets } = call;
      await lateAnswer;
      return {
        platform,
        results: targets.map((target) => ({
          platform,
          postId: target.postId,
          status: "missing_permission" as const,
          metrics: {},
          fetchedAt: new Date().toISOString(),
        })),
      };
    });

    // A background read times out while X still has the request…
    const late = await prisma.postAnalytics.findFirstOrThrow({ where: { postId: "x-late" } });
    await refreshPostAnalytics({ rowIds: [late.id], deadline: Date.now() + 300 });
    // …a forced retry then reads the post, free because it was already read today…
    await refreshAnalyticsForUser(userId, { postIds: ["x-late"], force: true, accounts: false });
    expect(await prisma.postAnalytics.findFirstOrThrow({ where: { postId: "x-late" } })).toEqual(
      expect.objectContaining({ status: "ok", likes: 8 }),
    );
    // …and the abandoned read answers last.
    answerLate();
    await delay(100);

    const reread = await prisma.postAnalytics.findFirstOrThrow({ where: { postId: "x-late" } });
    expect(reread.xReadReservedAt).not.toBeNull();
    jest.clearAllMocks();
    await refreshAnalyticsForUser(userId, { postIds: ["x-next"], accounts: false });
    expect(mockedPostAnalytics).not.toHaveBeenCalled();
  });

  it("charges an X read held behind a publish to the UTC day it is sent", async () => {
    process.env.X_ANALYTICS_DAILY_POST_READS = "1";
    const midnight = startOfUtcDay(new Date()).getTime() + 2 * 24 * HOUR;
    fakeClock(midnight - 2000);
    try {
      await createPost("x-day-1", new Date(Date.now() - HOUR), { x1: { platform: "x", postId: "811" } });
      await createPost("x-day-2", new Date(Date.now() - HOUR), { x1: { platform: "x", postId: "812" } });
      await ensureAnalyticsRowsForUser(userId, { postIds: ["x-day-1", "x-day-2"] });
      respondWith({ "811": { likes: 1 }, "812": { likes: 2 } });

      // The read waits for a publish to the account while the clock passes UTC midnight.
      let finishPublishing!: () => void;
      const publishing = withAccountLock("x1", () => new Promise<void>((resolve) => (finishPublishing = resolve)));
      const refresh = refreshAnalyticsForUser(userId, { postIds: ["x-day-1"], accounts: false });
      await delay(300);
      jest.setSystemTime(midnight + 1000);
      finishPublishing();
      await publishing;
      await refresh;

      expect(mockedPostAnalytics).toHaveBeenCalledTimes(1);
      const sent = await prisma.postAnalytics.findFirstOrThrow({ where: { postId: "x-day-1" } });
      expect(sent.xReadReservedAt!.getTime()).toBeGreaterThanOrEqual(midnight);
      // That read spent the new day's only read.
      jest.clearAllMocks();
      await refreshAnalyticsForUser(userId, { postIds: ["x-day-2"], accounts: false });
      expect(mockedPostAnalytics).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("reserves again for the new day when a reservation completes after UTC midnight", async () => {
    process.env.X_ANALYTICS_DAILY_POST_READS = "1";
    const midnight = startOfUtcDay(new Date()).getTime() + 2 * 24 * HOUR;
    fakeClock(midnight - 2000);
    const transaction = prisma.$transaction.bind(prisma) as (...args: unknown[]) => Promise<unknown>;
    const reservation = jest.spyOn(prisma, "$transaction").mockImplementation((async (...args: unknown[]) => {
      const result = await transaction(...args);
      // The budget transaction commits just as the UTC day ends.
      if (typeof args[0] === "function" && Date.now() < midnight) jest.setSystemTime(midnight + 1000);
      return result;
    }) as never);
    try {
      await createPost("x-edge-1", new Date(Date.now() - HOUR), { x1: { platform: "x", postId: "821" } });
      await createPost("x-edge-2", new Date(Date.now() - HOUR), { x1: { platform: "x", postId: "822" } });
      respondWith({ "821": { likes: 1 }, "822": { likes: 2 } });

      await refreshAnalyticsForUser(userId, { postIds: ["x-edge-1"], accounts: false });

      const sent = await prisma.postAnalytics.findFirstOrThrow({ where: { postId: "x-edge-1" } });
      expect(sent).toEqual(expect.objectContaining({ status: "ok" }));
      expect(sent.xReadReservedAt!.getTime()).toBeGreaterThanOrEqual(midnight);
      jest.clearAllMocks();
      await refreshAnalyticsForUser(userId, { postIds: ["x-edge-2"], accounts: false });
      expect(mockedPostAnalytics).not.toHaveBeenCalled();
    } finally {
      reservation.mockRestore();
      jest.useRealTimers();
    }
  });

  it("reserves and reads only rows whose lease the worker still holds", async () => {
    process.env.X_ANALYTICS_DAILY_POST_READS = "1";
    await createPost("x-lost", new Date(Date.now() - HOUR), { x1: { platform: "x", postId: "831" } });
    await ensureAnalyticsRowsForUser(userId, { postIds: ["x-lost"] });
    respondWith({ "831": { likes: 1 } });
    const releaseBudgetLock = await holdXBudgetLock();

    // While the refresh waits for the budget lock, its lease expires and another worker claims the row.
    const refresh = refreshAnalyticsForUser(userId, { postIds: ["x-lost"], accounts: false });
    await delay(300);
    await prisma.postAnalytics.updateMany({
      where: { postId: "x-lost" },
      data: { leaseToken: "other-worker", leaseUntil: new Date(Date.now() + 60_000) },
    });
    await releaseBudgetLock();
    await refresh;

    expect(mockedPostAnalytics).not.toHaveBeenCalled();
    expect(await prisma.postAnalytics.findFirstOrThrow({ where: { postId: "x-lost" } })).toEqual(
      expect.objectContaining({ xReadReservedAt: null, leaseToken: "other-worker", message: null }),
    );
  });

  it("reserves nothing when the deadline passes while waiting for the X budget lock", async () => {
    process.env.X_ANALYTICS_DAILY_POST_READS = "1";
    await createPost("x-wait", new Date(Date.now() - HOUR), { x1: { platform: "x", postId: "841" } });
    await createPost("x-after", new Date(Date.now() - HOUR), { x1: { platform: "x", postId: "842" } });
    await ensureAnalyticsRowsForUser(userId, { postIds: ["x-wait", "x-after"] });
    respondWith({ "841": { likes: 1 }, "842": { likes: 2 } });
    const releaseBudgetLock = await holdXBudgetLock();

    const waiting = await prisma.postAnalytics.findFirstOrThrow({ where: { postId: "x-wait" } });
    await refreshPostAnalytics({ rowIds: [waiting.id], deadline: Date.now() + 300 });
    await releaseBudgetLock();
    await delay(200);

    // The abandoned worker sent nothing, so the day's only read is still available.
    expect(mockedPostAnalytics).not.toHaveBeenCalled();
    const after = await prisma.postAnalytics.findFirstOrThrow({ where: { postId: "x-wait" } });
    expect(after.xReadReservedAt).toBeNull();
    await refreshAnalyticsForUser(userId, { postIds: ["x-after"], accounts: false });
    expect(postProviderCalls().map((call) => call.targets)).toEqual([["842"]]);
  });

  it("charges an X request sent after UTC midnight to the new day", async () => {
    process.env.X_ANALYTICS_DAILY_POST_READS = "2";
    const midnight = startOfUtcDay(new Date()).getTime() + 2 * 24 * HOUR;
    fakeClock(midnight - 2000);
    try {
      for (const [index, postId] of ["x-mid-1", "x-mid-2", "x-mid-3", "x-mid-4"].entries())
        await createPost(postId, new Date(Date.now() - HOUR), { x1: { platform: "x", postId: `85${index}` } });
      // The SDK sends a batch's recent and older posts in separate requests; the second one
      // goes out after UTC midnight.
      const requests: string[][] = [];
      mockedPostAnalytics.mockImplementationOnce(async ({ platform, targets, options }) => {
        const gate =
          (options?.x as { beforeAnalyticsRead?: (ids: string[]) => Promise<string[]> } | undefined)
            ?.beforeAnalyticsRead ?? (async (ids: string[]) => ids);
        const [first, ...later] = targets.map((target) => target.postId);
        const sent = await gate([first]);
        jest.setSystemTime(midnight + 1000);
        sent.push(...(await gate(later)));
        requests.push([first], later);
        return {
          platform,
          results: targets.map((target) => ({
            platform,
            postId: target.postId,
            status: sent.includes(target.postId) ? ("ok" as const) : ("pending" as const),
            metrics: sent.includes(target.postId) ? { likes: 1 } : {},
            fetchedAt: new Date().toISOString(),
          })),
        };
      });

      await refreshAnalyticsForUser(userId, { postIds: ["x-mid-1", "x-mid-2"], accounts: false });

      const reservedAt = async (platformPostId: string) => {
        const row = await prisma.postAnalytics.findFirstOrThrow({ where: { platformPostId } });
        return row.xReadReservedAt!.getTime();
      };
      const [first, second] = [await reservedAt(requests[0][0]), await reservedAt(requests[1][0])];
      expect(first).toBeLessThan(midnight);
      expect(second).toBeGreaterThanOrEqual(midnight);

      // The new day has one read left, not two.
      respondWith({ "852": { likes: 1 }, "853": { likes: 1 } });
      jest.clearAllMocks();
      await refreshAnalyticsForUser(userId, { postIds: ["x-mid-3", "x-mid-4"], accounts: false });
      expect(postProviderCalls().flatMap((call) => call.targets)).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it("reserves each post in a request sent after UTC midnight for the new day", async () => {
    process.env.X_ANALYTICS_DAILY_POST_READS = "2";
    const midnight = startOfUtcDay(new Date()).getTime() + 2 * 24 * HOUR;
    fakeClock(midnight - 2000);
    try {
      await createPost("x-recent", new Date(Date.now() - HOUR), { x1: { platform: "x", postId: "861" } });
      await createPost("x-older", new Date(Date.now() - HOUR), { x1: { platform: "x", postId: "862" } });
      await createPost("x-next-day", new Date(Date.now() - HOUR), { x1: { platform: "x", postId: "863" } });
      // The recent post is read privately before midnight, then retried publicly after it;
      // the older post's request follows the retry.
      mockedPostAnalytics.mockImplementationOnce(async ({ platform, targets, options }) => {
        const gate = (options?.x as { beforeAnalyticsRead: (ids: string[]) => Promise<string[]> }).beforeAnalyticsRead;
        const sent = await gate(["861"]);
        jest.setSystemTime(midnight + 1000);
        sent.push(...(await gate(["861"])), ...(await gate(["862"])));
        return {
          platform,
          results: targets.map((target) => ({
            platform,
            postId: target.postId,
            status: sent.includes(target.postId) ? ("ok" as const) : ("pending" as const),
            metrics: {},
            fetchedAt: new Date().toISOString(),
          })),
        };
      });

      await refreshAnalyticsForUser(userId, { postIds: ["x-recent", "x-older"], accounts: false });

      for (const postId of ["x-recent", "x-older"]) {
        const row = await prisma.postAnalytics.findFirstOrThrow({ where: { postId } });
        expect(row.xReadReservedAt!.getTime()).toBeGreaterThanOrEqual(midnight);
      }
      // Both posts were read on the new day, which used up its two reads.
      jest.clearAllMocks();
      respondWith({ "863": { likes: 1 } });
      await refreshAnalyticsForUser(userId, { postIds: ["x-next-day"], accounts: false });
      expect(mockedPostAnalytics).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
});
