import { isSocialPlatformEnabled } from "@/lib/config";
import { postToAccounts } from "@/lib/posting";
import type { PostingResult } from "@/lib/posting";
import { toAccountResultsMap } from "@/lib/posting/account-results";
import { dispatchDueScheduledPosts } from "@/lib/posting/scheduled-dispatcher";
import { prisma } from "@/lib/prisma";
import { validatePostForAccounts } from "@/lib/validation/sdk-validation";
import { dispatchPostWebhooks } from "@/lib/webhooks";

jest.mock("@/lib/webhooks", () => ({ dispatchPostWebhooks: jest.fn() }));
jest.mock("@/lib/notifications/disconnect-notifications", () => ({
  dispatchDisconnectNotifications: jest.fn(async () => {}),
}));

jest.mock("@/lib/config", () => ({
  countAccountsByPlatform: (accounts: Array<{ platform: string }> = []) =>
    accounts.reduce<Record<string, number>>((counts, account) => {
      counts[account.platform] = (counts[account.platform] ?? 0) + 1;
      return counts;
    }, {}),
  getPlatformName: (platform: string) => platform,
  isSocialPlatformEnabled: jest.fn(),
}));

jest.mock("@/lib/prisma", () => ({
  prisma: {
    publishAttempt: { count: jest.fn(), deleteMany: jest.fn(), groupBy: jest.fn() },
    tikTokUploadInitAttempt: { deleteMany: jest.fn() },
    tikTokUploadPause: { findMany: jest.fn(async () => []) },
    publishCheckpoint: { findMany: jest.fn() },
    post: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      updateMany: jest.fn(),
      update: jest.fn(),
      count: jest.fn(),
    },
    user: {
      findUnique: jest.fn(),
    },
    connectedAccount: {
      count: jest.fn(),
      findMany: jest.fn(),
    },
    webhookEndpoint: {
      findMany: jest.fn(),
      update: jest.fn(),
    },
  },
}));

jest.mock("@/lib/posting", () => ({
  postToAccounts: jest.fn(),
  repostToAccounts: jest.fn(),
  getPostingSummary: (results: Array<{ success: boolean }>) => {
    const successCount = results.filter((r) => r.success).length;
    const failureCount = results.length - successCount;
    return { successCount, failureCount, overallSuccess: successCount > 0 && failureCount === 0 };
  },
}));

jest.mock("@/lib/validation/sdk-validation", () => ({
  validatePostForAccounts: jest.fn(),
}));

jest.mock("@simple-post/sdk", () => ({
  isThreadCapable: (platform: string) => ["x", "threads", "bluesky", "mastodon"].includes(platform),
  isRepostCapablePlatform: (platform: string) => ["x", "bluesky", "threads", "linkedin"].includes(platform),
  isQuoteCapablePlatform: (platform: string) => ["x", "bluesky", "threads", "linkedin"].includes(platform),
}));

const prismaMock = prisma as unknown as {
  post: {
    findMany: jest.Mock;
    findFirst: jest.Mock;
    updateMany: jest.Mock;
    update: jest.Mock;
    count: jest.Mock;
  };
  user: {
    findUnique: jest.Mock;
  };
  connectedAccount: {
    count: jest.Mock;
    findMany: jest.Mock;
  };
  webhookEndpoint: {
    findMany: jest.Mock;
    update: jest.Mock;
  };
};
const postToAccountsMock = postToAccounts as jest.Mock;
const isSocialPlatformEnabledMock = isSocialPlatformEnabled as jest.MockedFunction<typeof isSocialPlatformEnabled>;
const validatePostForAccountsMock = validatePostForAccounts as jest.MockedFunction<typeof validatePostForAccounts>;

interface DuePostFixture {
  id: string;
  message?: string;
  accountOptions?: unknown;
  accountOverrides?: unknown;
  thread?: unknown;
  accountResults?: unknown;
  threadResults?: unknown;
  media?: unknown[];
  accounts: Array<{ id: string; platform: string }>;
  quotePostId?: string | null;
  tiktokRetryApproved?: boolean;
  errorDetails?: unknown;
  quotePost?: { status: string } | null;
  workspaceReview?: { post: { workspaceId: string } } | null;
}

function duePost(fixture: DuePostFixture) {
  return {
    userId: "user-1",
    updatedAt: new Date("2026-09-01T10:00:00Z"),
    scheduledFor: new Date("2026-09-01T11:00:00Z"),
    repostDueAt: new Date("2026-09-01T12:00:00Z"),
    message: "hello",
    accountOptions: null,
    accountOverrides: null,
    thread: null,
    accountResults: null,
    repostEnabled: false,
    repostDelayHours: 12,
    quotePostId: null,
    quotePost: null,
    media: [],
    ...fixture,
  };
}

function successFor(accountIds: string[], platform = "x"): PostingResult[] {
  return accountIds.map((accountId) => ({
    accountId,
    platform,
    success: true,
    postId: `post-${accountId}`,
  }));
}

/**
 * Routes prisma.post.updateMany calls: the stale-pending sweep matches
 * `where.status === "pending"`, claims match `where.status === "scheduled"`.
 */
function mockUpdateMany({
  claims = {},
  repostClaims = {},
}: {
  claims?: Record<string, number>;
  repostClaims?: Record<string, number>;
}) {
  prismaMock.post.updateMany.mockImplementation(
    ({ where }: { where: { status?: string; repostStatus?: string; id?: unknown } }) => {
      if (where.status === "pending") {
        if (typeof where.id === "string") return Promise.resolve({ count: 1 });
        const ids = (where.id as { in?: string[] } | undefined)?.in ?? [];
        return Promise.resolve({ count: ids.length });
      }
      if (where.repostStatus === "pending") {
        const ids = (where.id as { in?: string[] } | undefined)?.in ?? [];
        return Promise.resolve({ count: ids.length });
      }
      if (where.status === "scheduled" && typeof where.id === "string") {
        return Promise.resolve({ count: claims[where.id] ?? 1 });
      }
      if (where.repostStatus === "scheduled" && typeof where.id === "string") {
        return Promise.resolve({ count: repostClaims[where.id] ?? 1 });
      }
      throw new Error(`Unexpected updateMany where: ${JSON.stringify(where)}`);
    },
  );
}

/**
 * Routes prisma.post.findMany calls: the stale-pending sweep queries
 * `where.status === "pending"`, the due-post fetch `where.status === "scheduled"`.
 */
function mockFindMany({
  due = [],
  dueReposts = [],
  stale = [],
  staleReposts = [],
}: {
  due?: unknown[];
  dueReposts?: unknown[];
  stale?: Array<{ id: string; userId: string; message: string }>;
  staleReposts?: Array<{ id: string }>;
}) {
  prismaMock.post.findMany.mockImplementation(({ where }: { where: { status?: string; repostStatus?: string } }) => {
    if ("firstCommentStatus" in where) return Promise.resolve([]);
    if (typeof where.status === "object") return Promise.resolve([]);
    if (where.status === "pending") return Promise.resolve(stale);
    if (where.repostStatus === "pending") return Promise.resolve(staleReposts);
    if (where.status === "scheduled") return Promise.resolve(due);
    if (where.status === "published" && where.repostStatus === "scheduled") return Promise.resolve(dueReposts);
    throw new Error(`Unexpected findMany where: ${JSON.stringify(where)}`);
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  isSocialPlatformEnabledMock.mockReturnValue(true);
  prismaMock.user.findUnique.mockResolvedValue({
    subscription: {
      status: "active",
      planKey: "pro",
      stripeCustomerId: "cus_test",
      stripeSubscriptionId: "sub_test",
      stripePriceId: "price_pro",
      currentPeriodStart: new Date(Date.now() - 24 * 60 * 60 * 1000),
      currentPeriodEnd: new Date(Date.now() + 24 * 60 * 60 * 1000),
      cancelAtPeriodEnd: false,
      canceledAt: null,
      trialEndsAt: null,
    },
  });
  prismaMock.connectedAccount.count.mockResolvedValue(1);
  prismaMock.connectedAccount.findMany.mockResolvedValue([]);
  prismaMock.webhookEndpoint.findMany.mockResolvedValue([]);
  mockFindMany({});
  prismaMock.post.count.mockResolvedValue(0);
  jest.mocked(prisma.publishAttempt.count).mockResolvedValue(0);
  jest.mocked(prisma.publishAttempt.deleteMany).mockResolvedValue({ count: 0 });
  jest.mocked(prisma.publishAttempt.groupBy).mockResolvedValue([]);
  jest.mocked(prisma.publishCheckpoint.findMany).mockResolvedValue([]);
  prismaMock.post.update.mockResolvedValue({});
  prismaMock.post.findFirst.mockResolvedValue(null);
  validatePostForAccountsMock.mockImplementation(async ({ accountIds }) => ({
    platforms: ["x"],
    results: [],
    summary: { errors: [], warnings: [], isValid: true },
    accounts: accountIds.map((id) => ({ id })) as Awaited<ReturnType<typeof validatePostForAccounts>>["accounts"],
  }));
  mockUpdateMany({});
});

const T_X = new Date("2026-09-01T13:00:00Z");
const T_BSKY = new Date("2026-09-01T14:00:00Z");

const accounts = [
  { id: "x1", platform: "x" },
  { id: "b1", platform: "bluesky" },
];

function staggeredPost(overrides: Partial<ReturnType<typeof duePost>> & { accountSchedules?: unknown } = {}) {
  return {
    ...duePost({ id: "p1", accounts }),
    scheduledFor: T_X,
    accountSchedules: [
      { accountId: "x1", scheduledFor: T_X },
      { accountId: "b1", scheduledFor: T_BSKY },
    ],
    ...overrides,
  };
}

function failureFor(accountId: string, platform: string, error = "API_ERROR"): PostingResult {
  return { accountId, platform, success: false, error, message: `${platform} failed` };
}

function lastUpdate() {
  const calls = prismaMock.post.update.mock.calls;
  return calls.at(-1)![0].data as Record<string, unknown>;
}

function setNow(date: Date) {
  jest.useFakeTimers({ now: date, doNotFake: ["nextTick", "setImmediate", "setTimeout", "clearTimeout"] });
}

afterEach(() => {
  jest.useRealTimers();
});

describe("staggered per-account schedules", () => {
  it("publishes only the due account, then moves the pointer to the next account without a webhook", async () => {
    setNow(T_X);
    mockFindMany({ due: [staggeredPost()] });
    postToAccountsMock.mockResolvedValue(successFor(["x1"]));

    const result = await dispatchDueScheduledPosts();

    expect(postToAccountsMock).toHaveBeenCalledTimes(1);
    expect(postToAccountsMock.mock.calls[0][3]).toEqual(["x1"]);
    expect(validatePostForAccountsMock).toHaveBeenCalledWith(expect.objectContaining({ accountIds: ["x1"] }));
    expect(result.postResults).toMatchObject([{ postId: "p1", status: "scheduled" }]);
    expect(result.publishedPosts).toBe(0);
    const data = lastUpdate();
    expect(data).toMatchObject({ status: "scheduled", scheduledFor: T_BSKY, errorMessage: null });
    expect(data.accountResults).toEqual({ x1: expect.objectContaining({ success: true }) });
    expect(data).not.toHaveProperty("publishedAt");
    expect(data).not.toHaveProperty("repostStatus");
    expect(dispatchPostWebhooks).not.toHaveBeenCalled();
  });

  it("publishes the remaining account in the second batch and fires the published webhook once", async () => {
    setNow(T_BSKY);
    mockFindMany({
      due: [
        staggeredPost({
          scheduledFor: T_BSKY,
          accountResults: toAccountResultsMap(successFor(["x1"])),
          repostEnabled: true,
        }),
      ],
    });
    postToAccountsMock.mockResolvedValue(successFor(["b1"], "bluesky"));

    await dispatchDueScheduledPosts();

    expect(prismaMock.post.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "p1", status: "scheduled", scheduledFor: T_BSKY }),
      }),
    );
    expect(postToAccountsMock.mock.calls[0][3]).toEqual(["b1"]);
    const data = lastUpdate();
    expect(data).toMatchObject({ status: "published", repostStatus: "scheduled" });
    expect(data.publishedAt).toBeInstanceOf(Date);
    expect(data.accountResults).toEqual({
      x1: expect.objectContaining({ success: true }),
      b1: expect.objectContaining({ success: true }),
    });
    expect(dispatchPostWebhooks).toHaveBeenCalledTimes(1);
    expect(dispatchPostWebhooks).toHaveBeenCalledWith(
      "user-1",
      "post.published",
      expect.objectContaining({ id: "p1" }),
    );
  });

  it("keeps going after a failure in the first batch and fails the post once the last account is done", async () => {
    setNow(T_X);
    mockFindMany({ due: [staggeredPost()] });
    postToAccountsMock.mockResolvedValue([failureFor("x1", "x")]);

    const first = await dispatchDueScheduledPosts();

    expect(first.postResults).toMatchObject([{ postId: "p1", status: "scheduled" }]);
    const batchOne = lastUpdate();
    expect(batchOne).toMatchObject({ status: "scheduled", scheduledFor: T_BSKY, errorMessage: null });
    expect(batchOne.errorDetails).toBeDefined();
    expect(batchOne.accountResults).toEqual({ x1: expect.objectContaining({ success: false, error: "API_ERROR" }) });
    expect(dispatchPostWebhooks).not.toHaveBeenCalled();

    jest.clearAllMocks();
    setNow(T_BSKY);
    mockFindMany({
      due: [
        staggeredPost({
          scheduledFor: T_BSKY,
          accountResults: batchOne.accountResults,
        }),
      ],
    });
    postToAccountsMock.mockResolvedValue(successFor(["b1"], "bluesky"));
    prismaMock.post.update.mockResolvedValue({});
    mockUpdateMany({});

    const second = await dispatchDueScheduledPosts();

    expect(postToAccountsMock.mock.calls[0][3]).toEqual(["b1"]);
    expect(second.postResults).toMatchObject([{ postId: "p1", status: "failed" }]);
    const final = lastUpdate();
    expect(final).toMatchObject({ status: "failed", errorMessage: "x failed" });
    expect(final.errorDetails).toMatchObject({ failedPlatforms: [expect.objectContaining({ accountId: "x1" })] });
    expect(final.accountResults).toEqual({
      x1: expect.objectContaining({ success: false }),
      b1: expect.objectContaining({ success: true }),
    });
    expect(dispatchPostWebhooks).toHaveBeenCalledTimes(1);
    expect(dispatchPostWebhooks).toHaveBeenCalledWith("user-1", "post.failed", expect.objectContaining({ id: "p1" }));
  });

  it("fails a post whose last batch succeeds when an earlier batch failed", async () => {
    setNow(T_BSKY);
    mockFindMany({
      due: [
        staggeredPost({
          scheduledFor: T_BSKY,
          accountResults: toAccountResultsMap([failureFor("x1", "x")]),
        }),
      ],
    });
    postToAccountsMock.mockResolvedValue(successFor(["b1"], "bluesky"));

    await dispatchDueScheduledPosts();

    expect(lastUpdate()).toMatchObject({ status: "failed" });
    expect(dispatchPostWebhooks).toHaveBeenCalledWith("user-1", "post.failed", expect.anything());
  });

  it("schedules a deferred retry no later than the next account's time", async () => {
    const tiktokAccounts = [
      { id: "t1", platform: "tiktok" },
      { id: "b1", platform: "bluesky" },
    ];
    const t0 = new Date("2026-09-01T13:00:00Z");
    const nextRow = new Date("2026-09-01T13:00:30Z");
    setNow(t0);
    mockFindMany({
      due: [
        staggeredPost({
          accounts: tiktokAccounts,
          accountSchedules: [
            { accountId: "t1", scheduledFor: t0 },
            { accountId: "b1", scheduledFor: nextRow },
          ],
        }),
      ],
    });
    postToAccountsMock.mockResolvedValue([failureFor("t1", "tiktok", "LOCAL_RATE_LIMIT")]);

    await dispatchDueScheduledPosts();

    const deferred = lastUpdate();
    expect(deferred).toMatchObject({ status: "scheduled", scheduledFor: nextRow });
    expect(deferred.errorDetails).toMatchObject({ retryAccountIds: ["t1"] });
    expect(dispatchPostWebhooks).not.toHaveBeenCalled();

    // The retry is later than the next row when the next row is far away.
    jest.clearAllMocks();
    setNow(t0);
    mockFindMany({
      due: [
        staggeredPost({
          accounts: tiktokAccounts,
          accountSchedules: [
            { accountId: "t1", scheduledFor: t0 },
            { accountId: "b1", scheduledFor: T_BSKY },
          ],
        }),
      ],
    });
    postToAccountsMock.mockResolvedValue([failureFor("t1", "tiktok", "LOCAL_RATE_LIMIT")]);
    prismaMock.post.update.mockResolvedValue({});
    mockUpdateMany({});
    await dispatchDueScheduledPosts();
    expect(lastUpdate()).toMatchObject({ scheduledFor: new Date(t0.getTime() + 60_000) });
  });

  it("retries a deferred account together with accounts that became due", async () => {
    const tiktokAccounts = [
      { id: "t1", platform: "tiktok" },
      { id: "b1", platform: "bluesky" },
      { id: "x1", platform: "x" },
    ];
    const nextRow = new Date("2026-09-01T13:00:30Z");
    setNow(nextRow);
    mockFindMany({
      due: [
        staggeredPost({
          accounts: tiktokAccounts,
          scheduledFor: nextRow,
          accountSchedules: [
            { accountId: "t1", scheduledFor: T_X },
            { accountId: "b1", scheduledFor: nextRow },
            { accountId: "x1", scheduledFor: T_BSKY },
          ],
          accountResults: toAccountResultsMap([failureFor("t1", "tiktok", "LOCAL_RATE_LIMIT")]),
          errorDetails: { retryAccountIds: ["t1"], failedPlatforms: [failureFor("t1", "tiktok", "LOCAL_RATE_LIMIT")] },
        }),
      ],
    });
    postToAccountsMock.mockResolvedValue([...successFor(["t1"], "tiktok"), ...successFor(["b1"], "bluesky")]);

    await dispatchDueScheduledPosts();

    expect([...(postToAccountsMock.mock.calls[0][3] as string[])].sort()).toEqual(["b1", "t1"]);
    const data = lastUpdate();
    // x1 is still waiting for its own time; the retry bookkeeping is cleared.
    expect(data).toMatchObject({ status: "scheduled", scheduledFor: T_BSKY, errorMessage: null });
    expect(dispatchPostWebhooks).not.toHaveBeenCalled();
  });

  it("retries a non-TikTok rate-limited account only, keeping later accounts scheduled", async () => {
    setNow(T_X);
    mockFindMany({ due: [staggeredPost()] });
    postToAccountsMock.mockResolvedValue([failureFor("x1", "x", "LOCAL_RATE_LIMIT")]);

    await dispatchDueScheduledPosts();

    const data = lastUpdate();
    expect(data).toMatchObject({ status: "scheduled", scheduledFor: new Date(T_X.getTime() + 60_000) });
    expect(data.errorDetails).toMatchObject({ retryAccountIds: ["x1"] });
    expect(dispatchPostWebhooks).not.toHaveBeenCalled();
  });

  it("only considers due accounts for disabled providers", async () => {
    setNow(T_X);
    mockFindMany({ due: [staggeredPost()] });
    postToAccountsMock.mockResolvedValue(successFor(["x1"]));
    isSocialPlatformEnabledMock.mockImplementation((platform) => platform !== "bluesky");

    await dispatchDueScheduledPosts();

    expect(postToAccountsMock).toHaveBeenCalledTimes(1);
    expect(postToAccountsMock.mock.calls[0][3]).toEqual(["x1"]);
  });

  it("defers when a due account's provider is disabled", async () => {
    setNow(T_X);
    mockFindMany({ due: [staggeredPost()] });
    isSocialPlatformEnabledMock.mockImplementation((platform) => platform !== "x");

    await dispatchDueScheduledPosts();

    expect(postToAccountsMock).not.toHaveBeenCalled();
  });

  it("treats an account without a stored time as due at the post's scheduledFor", async () => {
    setNow(T_X);
    mockFindMany({ due: [staggeredPost({ accountSchedules: [{ accountId: "b1", scheduledFor: T_BSKY }] })] });
    postToAccountsMock.mockResolvedValue(successFor(["x1"]));

    await dispatchDueScheduledPosts();

    expect(postToAccountsMock.mock.calls[0][3]).toEqual(["x1"]);
    expect(lastUpdate()).toMatchObject({ status: "scheduled", scheduledFor: T_BSKY });
  });

  describe("TikTok pauses", () => {
    const tiktokAccounts = [
      { id: "t1", platform: "tiktok" },
      { id: "b1", platform: "bluesky" },
    ];
    const tiktokThenBluesky = [
      { accountId: "t1", scheduledFor: T_X },
      { accountId: "b1", scheduledFor: T_BSKY },
    ];
    const pause = (code: string, resumeAt: Date | null = null) =>
      jest.mocked(prisma.tikTokUploadPause.findMany).mockResolvedValue([{ accountId: "t1", code, resumeAt }] as never);

    afterEach(() => {
      jest.mocked(prisma.tikTokUploadPause.findMany).mockResolvedValue([]);
    });

    it("does not pause the whole post when the paused account is hit mid-batch and later accounts remain", async () => {
      setNow(T_X);
      mockFindMany({ due: [staggeredPost({ accounts: tiktokAccounts, accountSchedules: tiktokThenBluesky })] });
      postToAccountsMock.mockResolvedValue([failureFor("t1", "tiktok", "TIKTOK_ACCOUNT_PAUSED")]);

      const result = await dispatchDueScheduledPosts();

      const data = lastUpdate();
      expect(data).toMatchObject({ status: "scheduled", tiktokPaused: false, scheduledFor: T_BSKY });
      expect(data.accountResults).toEqual({});
      expect(result.postResults).toMatchObject([{ postId: "p1", status: "scheduled" }]);
      expect(dispatchPostWebhooks).not.toHaveBeenCalled();
    });

    it("falls back to a post-level pause once only the paused account is left", async () => {
      setNow(T_BSKY);
      mockFindMany({
        due: [
          staggeredPost({
            accounts: tiktokAccounts,
            scheduledFor: T_BSKY,
            accountSchedules: tiktokThenBluesky,
            accountResults: toAccountResultsMap(successFor(["b1"], "bluesky")),
          }),
        ],
      });
      postToAccountsMock.mockResolvedValue([failureFor("t1", "tiktok", "TIKTOK_ACCOUNT_PAUSED")]);

      await dispatchDueScheduledPosts();

      expect(lastUpdate()).toMatchObject({ status: "scheduled", tiktokPaused: true });
    });

    it("moves the pointer to the next other account instead of pausing when only the paused account is due", async () => {
      setNow(T_X);
      pause("spam_risk_too_many_posts");
      mockFindMany({ due: [staggeredPost({ accounts: tiktokAccounts, accountSchedules: tiktokThenBluesky })] });

      const result = await dispatchDueScheduledPosts();

      expect(postToAccountsMock).not.toHaveBeenCalled();
      expect(lastUpdate()).toMatchObject({ status: "scheduled", tiktokPaused: false, scheduledFor: T_BSKY });
      expect(result.postResults).toMatchObject([{ postId: "p1", status: "scheduled" }]);
    });

    it("pauses the post as before when the paused account is the only one left", async () => {
      setNow(T_X);
      pause("spam_risk_too_many_posts");
      mockFindMany({
        due: [
          staggeredPost({
            accounts: tiktokAccounts,
            accountSchedules: tiktokThenBluesky,
            accountResults: toAccountResultsMap(successFor(["b1"], "bluesky")),
          }),
        ],
      });

      const result = await dispatchDueScheduledPosts();

      const data = lastUpdate();
      expect(data).toMatchObject({ status: "scheduled", tiktokPaused: true });
      expect(data).not.toHaveProperty("scheduledFor");
      expect(result.postResults).toMatchObject([{ status: "blocked" }]);
    });

    it("never moves the pointer into the past for a minute-limit pause of its own past row", async () => {
      setNow(T_X);
      pause("rate_limit_exceeded", new Date(T_X.getTime() + 30_000));
      mockFindMany({ due: [staggeredPost({ accounts: tiktokAccounts, accountSchedules: tiktokThenBluesky })] });

      await dispatchDueScheduledPosts();

      // T_X is the paused account's own (past) row; the retry is one minute out.
      expect(lastUpdate()).toMatchObject({ status: "scheduled", scheduledFor: new Date(T_X.getTime() + 60_000) });
      expect(lastUpdate().tiktokPaused).toBe(false);
    });

    it("keeps the retry pointer when only a minute-limited TikTok account is left", async () => {
      setNow(T_BSKY);
      pause("rate_limit_exceeded", new Date(T_BSKY.getTime() + 30_000));
      mockFindMany({
        due: [
          staggeredPost({
            accounts: tiktokAccounts,
            scheduledFor: T_X,
            accountSchedules: tiktokThenBluesky,
            accountResults: toAccountResultsMap(successFor(["b1"], "bluesky")),
          }),
        ],
      });

      await dispatchDueScheduledPosts();

      expect(lastUpdate()).toMatchObject({ scheduledFor: new Date(T_BSKY.getTime() + 60_000) });
    });
  });

  describe("deferred account retries", () => {
    const threeAccounts = [
      { id: "i1", platform: "instagram" },
      { id: "b1", platform: "bluesky" },
      { id: "x1", platform: "x" },
    ];
    const retryAt = new Date("2026-09-01T13:05:00Z");
    const bluesky = new Date("2026-09-01T13:01:00Z");
    const x = new Date("2026-09-01T13:10:00Z");
    const deferredPost = (overrides: Record<string, unknown> = {}) =>
      staggeredPost({
        accounts: threeAccounts,
        scheduledFor: bluesky,
        accountSchedules: [
          { accountId: "i1", scheduledFor: T_X },
          { accountId: "b1", scheduledFor: bluesky },
          { accountId: "x1", scheduledFor: x },
        ],
        accountResults: toAccountResultsMap([failureFor("i1", "instagram", "PREPARATION_ERROR")]),
        errorDetails: {
          retryAccountIds: ["i1"],
          retryAccountTimes: { i1: retryAt.toISOString() },
          failedPlatforms: [failureFor("i1", "instagram", "PREPARATION_ERROR")],
        },
        ...overrides,
      });

    it("does not pull a deferred account into a later account's batch before its own retry time", async () => {
      setNow(bluesky);
      mockFindMany({ due: [deferredPost()] });
      postToAccountsMock.mockResolvedValue(successFor(["b1"], "bluesky"));

      await dispatchDueScheduledPosts();

      expect(postToAccountsMock.mock.calls[0][3]).toEqual(["b1"]);
      const data = lastUpdate();
      // Pointer = earliest of the next unattempted row (x1 at 13:10) and the retry (13:05).
      expect(data).toMatchObject({ status: "scheduled", scheduledFor: retryAt });
      expect(data.errorDetails).toMatchObject({
        retryAccountIds: ["i1"],
        retryAccountTimes: { i1: retryAt.toISOString() },
      });
      expect(dispatchPostWebhooks).not.toHaveBeenCalled();
    });

    it("keeps the post scheduled for the retry when every other account is done", async () => {
      setNow(bluesky);
      mockFindMany({
        due: [
          deferredPost({
            accountSchedules: [
              { accountId: "i1", scheduledFor: T_X },
              { accountId: "b1", scheduledFor: bluesky },
              { accountId: "x1", scheduledFor: bluesky },
            ],
          }),
        ],
      });
      postToAccountsMock.mockResolvedValue([...successFor(["b1"], "bluesky"), ...successFor(["x1"])]);

      await dispatchDueScheduledPosts();

      expect(lastUpdate()).toMatchObject({ status: "scheduled", scheduledFor: retryAt });
      expect(lastUpdate().status).not.toBe("failed");
      expect(dispatchPostWebhooks).not.toHaveBeenCalled();
    });

    it("retries the deferred account once its own time has arrived", async () => {
      setNow(retryAt);
      mockFindMany({
        due: [
          deferredPost({
            scheduledFor: retryAt,
            accountResults: toAccountResultsMap([
              failureFor("i1", "instagram", "PREPARATION_ERROR"),
              ...successFor(["b1"], "bluesky"),
            ]),
          }),
        ],
      });
      postToAccountsMock.mockResolvedValue(successFor(["i1"], "instagram"));

      await dispatchDueScheduledPosts();

      expect(postToAccountsMock.mock.calls[0][3]).toEqual(["i1"]);
      expect(lastUpdate()).toMatchObject({ status: "scheduled", scheduledFor: x });
    });

    it("records a per-account retry time when a deferral is scheduled", async () => {
      const t0 = new Date("2026-09-01T13:00:00Z");
      setNow(t0);
      mockFindMany({
        due: [
          staggeredPost({
            accounts: [{ id: "t1", platform: "tiktok" }, ...accounts.slice(1)],
            accountSchedules: [
              { accountId: "t1", scheduledFor: t0 },
              { accountId: "b1", scheduledFor: T_BSKY },
            ],
          }),
        ],
      });
      postToAccountsMock.mockResolvedValue([failureFor("t1", "tiktok", "LOCAL_RATE_LIMIT")]);

      await dispatchDueScheduledPosts();

      expect(lastUpdate().errorDetails).toMatchObject({
        retryAccountIds: ["t1"],
        retryAccountTimes: { t1: new Date(t0.getTime() + 60_000).toISOString() },
      });
    });
  });

  it("publishes a non-staggered post to every account as before", async () => {
    setNow(T_X);
    mockFindMany({ due: [{ ...duePost({ id: "p1", accounts }), scheduledFor: T_X }] });
    postToAccountsMock.mockResolvedValue([...successFor(["x1"]), ...successFor(["b1"], "bluesky")]);

    await dispatchDueScheduledPosts();

    expect(postToAccountsMock.mock.calls[0][3]).toEqual(["x1", "b1"]);
    expect(lastUpdate()).toMatchObject({ status: "published" });
    expect(dispatchPostWebhooks).toHaveBeenCalledTimes(1);
  });

  it("selects the per-account schedules when loading due posts", async () => {
    mockFindMany({});
    await dispatchDueScheduledPosts();
    const dueQuery = prismaMock.post.findMany.mock.calls.find(
      ([args]) => (args as { where: { status?: string } }).where.status === "scheduled",
    )?.[0];
    expect(dueQuery.include.accountSchedules).toEqual({ select: { accountId: true, scheduledFor: true } });
    expect(dueQuery.where).toMatchObject({ status: "scheduled", tiktokPaused: false });
  });
});
