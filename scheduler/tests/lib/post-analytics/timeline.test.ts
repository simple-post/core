import { timelineRows, timelineSeries } from "@/components/analytics/dashboard/timeline-series";
import { getAnalyticsSummary } from "@/lib/post-analytics/query";
import { prisma } from "@/lib/prisma";

jest.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: { findMany: jest.fn() },
    postAnalytics: { findMany: jest.fn() },
    accountAnalyticsSnapshot: { findMany: jest.fn() },
  },
}));
jest.mock("@/lib/post-analytics/service", () => ({ metricsFromColumns: () => ({}) }));
jest.mock("@/lib/security/connected-account-secrets", () => ({ decryptTokenMetadata: () => null }));

const filters = {
  period: "custom" as const,
  from: "2026-03-01",
  to: "2026-03-02",
  timeZone: "UTC",
  granularity: "day" as const,
  compare: false,
  topLimit: 0,
  splitTimeline: true,
};

beforeEach(() => {
  const accounts = ["instagram", "instagram", "youtube", "facebook"].map((platform, i) => ({
    id: String(i),
    platform,
    username: "user" + i,
    scope: "",
  }));
  jest.mocked(prisma.connectedAccount.findMany).mockResolvedValue(accounts as never);
  const publishedAt = new Date("2026-03-01T10:00:00Z");
  const shared = { postId: "shared", publishedAt, nextRefreshAt: publishedAt, status: "ok", fetchedAt: publishedAt };
  jest.mocked(prisma.postAnalytics.findMany).mockResolvedValue([
    {
      ...shared,
      id: "a",
      accountId: "0",
      platform: "instagram",
      views: 100,
      engagements: 20,
      averageWatchTimeSeconds: 2,
    },
    {
      ...shared,
      id: "b",
      accountId: "1",
      platform: "instagram",
      views: 300,
      engagements: 30,
      averageWatchTimeSeconds: 6,
    },
    { ...shared, id: "c", accountId: "2", platform: "youtube", views: 0, engagements: 0 },
    {
      ...shared,
      id: "d",
      accountId: "2",
      platform: "youtube",
      postId: "new",
      status: "pending",
      fetchedAt: null,
      publishedAt: new Date("2026-03-02T03:00:00Z"),
    },
  ] as never);
  jest.mocked(prisma.accountAnalyticsSnapshot.findMany).mockResolvedValue([]);
});

it("counts a shared post once per group, includes pending posts and keeps zero distinct from missing", async () => {
  const summary = await getAnalyticsSummary("user", filters);
  const [first, second] = summary.timeline;
  expect(first.posts).toBe(1);
  expect(first.byPlatform?.instagram).toMatchObject({
    posts: 1,
    engagements: 50,
    engagementRate: 0.125,
    metrics: { views: 400, averageWatchTimeSeconds: 5 },
  });
  expect(second.byPlatform?.youtube.posts).toBe(1);
  const accounts = timelineSeries(summary, "views", "byAccount");
  expect(accounts.map((series) => [series.title, series.total])).toEqual(
    expect.arrayContaining([
      ["Instagram · @user0", 100],
      ["Instagram · @user1", 300],
      ["YouTube · @user2", 0],
    ]),
  );
  const platforms = timelineSeries(summary, "views", "byPlatform");
  expect(platforms.find((series) => series.key === "youtube")?.data.map((point) => point.value)).toEqual([0, null]);
  expect(platforms[0].color).not.toEqual(platforms[1].color);
  expect(
    timelineSeries(summary, "posts", "byAccount")
      .find((series) => series.key === "1")
      ?.data.map((point) => point.value),
  ).toEqual([1, 0]);
  expect(timelineSeries(summary, "engagementRate", "byPlatform")[0].data[0].value).toBe(0.125);
});

it("carries follower counts forward within each group and includes platforms without posts", async () => {
  jest
    .mocked(prisma.accountAnalyticsSnapshot.findMany)
    .mockResolvedValueOnce([
      { accountId: "1", day: new Date("2026-03-01"), followers: 10 },
      { accountId: "0", day: new Date("2026-03-02"), followers: 42 },
      { accountId: "3", day: new Date("2026-03-02"), followers: 8 },
    ] as never)
    .mockResolvedValueOnce([{ accountId: "0", day: new Date("2026-02-28"), followers: 40 }] as never);
  const summary = await getAnalyticsSummary("user", filters);
  const platforms = timelineSeries(summary, "followers", "byPlatform");
  expect(platforms.find((series) => series.key === "instagram")?.data.map((point) => point.value)).toEqual([50, 52]);
  expect(platforms.find((series) => series.key === "facebook")?.total).toBe(8);
  expect(timelineSeries(summary, "followers", "byAccount").find((series) => series.key === "0")?.total).toBe(42);
  expect(timelineSeries(summary, "followers", "total")[0].total).toBe(60);
});

it("keeps the original summary shape outside the web dashboard", async () => {
  const summary = await getAnalyticsSummary("user", { ...filters, splitTimeline: false });
  expect(summary.timeline[0]).not.toHaveProperty("byAccount");
  expect(summary.timeline[0]).not.toHaveProperty("byPlatform");
  expect(timelineSeries(summary, "views", "total")[0].data.map((point) => point.value)).toEqual([400, null]);
});

it("aligns all lines on one axis with distinct strokes for accounts on the same platform", async () => {
  const summary = await getAnalyticsSummary("user", filters);
  const lines = timelineSeries(summary, "views", "byAccount");
  const first = lines.find((line) => line.key === "0")!;
  const second = lines.find((line) => line.key === "1")!;
  expect(first.color).toEqual(second.color);
  expect(first.dash).not.toEqual(second.dash);
  expect(timelineRows(lines)[0]).toMatchObject({
    start: summary.timeline[0].start,
    [first.dataKey]: 100,
    [second.dataKey]: 300,
  });
  const reordered = timelineSeries({ ...summary, byAccount: [...summary.byAccount].reverse() }, "views", "byAccount");
  expect(reordered.find((line) => line.key === "1")?.dash).toBe(second.dash);
});

it("uses the union of follower dates without backfilling before the first reading", async () => {
  jest.mocked(prisma.accountAnalyticsSnapshot.findMany).mockResolvedValueOnce([
    { accountId: "0", day: new Date("2026-03-01"), followers: 21 },
    { accountId: "2", day: new Date("2026-03-02"), followers: 35 },
  ] as never);
  const summary = await getAnalyticsSummary("user", filters);
  const lines = timelineSeries(summary, "followers", "byPlatform");
  const instagram = lines.find((line) => line.key === "instagram")!.dataKey;
  const youtube = lines.find((line) => line.key === "youtube")!.dataKey;
  expect(timelineRows(lines)).toEqual([
    { start: Date.parse("2026-03-01"), [instagram]: 21, [youtube]: null },
    { start: Date.parse("2026-03-02"), [instagram]: 21, [youtube]: 35 },
  ]);
});
