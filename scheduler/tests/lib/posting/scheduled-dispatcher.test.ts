import { isSocialPlatformEnabled } from "@/lib/config";
import { dispatchDisconnectNotifications } from "@/lib/notifications/disconnect-notifications";
import { commentOnAccounts, postToAccounts, repostToAccounts } from "@/lib/posting";
import type { PostingResult } from "@/lib/posting";
import { toAccountResultsMap } from "@/lib/posting/account-results";
import { dispatchDueScheduledPosts } from "@/lib/posting/scheduled-dispatcher";
import { prisma } from "@/lib/prisma";
import { collectUnusedStorage } from "@/lib/utils/storage-lifecycle";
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
    userFeature: {
      findUnique: jest.fn(async () => ({ userId: "user-1" })),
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
  commentOnAccounts: jest.fn(),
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
  getThreadsVideoProcessing: () => undefined,
  isThreadCapable: (platform: string) => ["x", "threads", "bluesky", "mastodon"].includes(platform),
  isRepostCapablePlatform: (platform: string) => ["x", "bluesky", "threads", "linkedin"].includes(platform),
  isQuoteCapablePlatform: (platform: string) => ["x", "bluesky", "threads", "linkedin"].includes(platform),
  isFirstCommentCapablePlatform: (platform: string) =>
    ["x", "bluesky", "threads", "linkedin", "telegram", "facebook", "instagram", "youtube"].includes(platform),
  hasFirstCommentPermission: (platform: string, scope?: string | null) => {
    if (["x", "bluesky", "threads", "linkedin", "telegram"].includes(platform)) return true;
    if (platform === "facebook") return (scope ?? "").includes("pages_manage_engagement");
    if (platform === "instagram")
      return (
        (scope ?? "").includes("instagram_business_manage_comments") ||
        (scope ?? "").includes("instagram_manage_comments")
      );
    if (platform === "youtube") return (scope ?? "").includes("youtube.force-ssl");
    return false;
  },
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
const repostToAccountsMock = repostToAccounts as jest.Mock;
const commentOnAccountsMock = commentOnAccounts as jest.Mock;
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
  accounts: Array<{ id: string; platform: string; scope?: string | null }>;
  firstCommentEnabled?: boolean;
  firstCommentText?: string | null;
  firstCommentDelayMinutes?: number;
  firstCommentDueAt?: Date | null;
  firstCommentStatus?: string;
  quotePostId?: string | null;
  tiktokRetryApproved?: boolean;
  errorDetails?: unknown;
  quotePost?: { status: string } | null;
  workspaceReview?: { snapshot?: unknown; post: { workspaceId: string } } | null;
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
    firstCommentEnabled: false,
    firstCommentText: null,
    firstCommentDelayMinutes: 0,
    firstCommentDueAt: null,
    firstCommentStatus: "not_applicable",
    quotePostId: null,
    quotePost: null,
    media: [],
    ...fixture,
  };
}

function dueRepost(fixture: DuePostFixture) {
  return {
    userId: "user-1",
    updatedAt: new Date("2026-09-01T10:00:00Z"),
    scheduledFor: new Date("2026-09-01T11:00:00Z"),
    repostDueAt: new Date("2026-09-01T12:00:00Z"),
    message: "hello",
    accountOptions: null,
    accountResults: null,
    repostDelayHours: 12,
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
  firstCommentClaims = {},
}: {
  claims?: Record<string, number>;
  repostClaims?: Record<string, number>;
  firstCommentClaims?: Record<string, number>;
}) {
  prismaMock.post.updateMany.mockImplementation(
    ({ where }: { where: { status?: string; repostStatus?: string; firstCommentStatus?: string; id?: unknown } }) => {
      if (where.status === "pending") {
        if (typeof where.id === "string") return Promise.resolve({ count: 1 });
        const ids = (where.id as { in?: string[] } | undefined)?.in ?? [];
        return Promise.resolve({ count: ids.length });
      }
      if (where.repostStatus === "pending") {
        const ids = (where.id as { in?: string[] } | undefined)?.in ?? [];
        return Promise.resolve({ count: ids.length });
      }
      if (where.firstCommentStatus === "pending") {
        const ids = (where.id as { in?: string[] } | undefined)?.in ?? [];
        return Promise.resolve({ count: ids.length });
      }
      if (where.status === "scheduled" && typeof where.id === "string") {
        return Promise.resolve({ count: claims[where.id] ?? 1 });
      }
      if (where.repostStatus === "scheduled" && typeof where.id === "string") {
        return Promise.resolve({ count: repostClaims[where.id] ?? 1 });
      }
      if (where.firstCommentStatus === "scheduled" && typeof where.id === "string") {
        return Promise.resolve({ count: firstCommentClaims[where.id] ?? 1 });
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
  dueFirstComments = [],
  stale = [],
  staleReposts = [],
  staleFirstComments = [],
}: {
  due?: unknown[];
  dueReposts?: unknown[];
  dueFirstComments?: unknown[];
  stale?: Array<{ id: string; userId: string; message: string }>;
  staleReposts?: Array<{ id: string }>;
  staleFirstComments?: Array<{ id: string }>;
}) {
  prismaMock.post.findMany.mockImplementation(
    ({ where }: { where: { status?: string; repostStatus?: string; firstCommentStatus?: string } }) => {
      if (typeof where.status === "object") return Promise.resolve([]);
      if (where.status === "pending") return Promise.resolve(stale);
      if (where.repostStatus === "pending") return Promise.resolve(staleReposts);
      if (where.firstCommentStatus === "pending") return Promise.resolve(staleFirstComments);
      if (where.status === "scheduled") return Promise.resolve(due);
      if (where.status === "published" && where.repostStatus === "scheduled") return Promise.resolve(dueReposts);
      if (where.status === "published" && where.firstCommentStatus === "scheduled")
        return Promise.resolve(dueFirstComments);
      throw new Error(`Unexpected findMany where: ${JSON.stringify(where)}`);
    },
  );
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

describe("dispatchDueScheduledPosts", () => {
  it("resumes a deferred Threads destination without rerunning an unrelated uncertain publish", async () => {
    const unknown = { accountId: "a1", platform: "x", success: false, error: "PUBLISH_OUTCOME_UNKNOWN" };
    const pending = { accountId: "a2", platform: "threads", success: false, error: "PREPARATION_ERROR" };
    mockFindMany({
      due: [
        duePost({
          id: "p1",
          accounts: [
            { id: "a1", platform: "x" },
            { id: "a2", platform: "threads" },
          ],
          accountResults: toAccountResultsMap([unknown, pending]),
          errorDetails: { retryAccountIds: ["a2"], failedPlatforms: [unknown, pending] },
        }),
      ],
    });
    postToAccountsMock.mockResolvedValue(successFor(["a2"], "threads"));
    isSocialPlatformEnabledMock.mockImplementation((platform) => platform !== "x");

    const result = await dispatchDueScheduledPosts();
    expect(postToAccountsMock).toHaveBeenCalledTimes(1);
    expect(postToAccountsMock.mock.calls[0][3]).toEqual(["a2"]);
    expect(result.postResults).toMatchObject([{ postId: "p1", status: "failed" }]);
    expect(prismaMock.post.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "p1" },
        data: expect.objectContaining({
          accountResults: expect.objectContaining({
            a1: expect.objectContaining({ error: "PUBLISH_OUTCOME_UNKNOWN" }),
            a2: expect.objectContaining({ success: true }),
          }),
          errorDetails: expect.objectContaining({ failedPlatforms: [expect.objectContaining({ accountId: "a1" })] }),
        }),
      }),
    );
  });

  it.each(["edited", "rescheduled"])("does not publish a snapshot that was %s after selection", async (change) => {
    const selected = duePost({ id: "p1", accounts: [{ id: "a1", platform: "x" }] });
    mockFindMany({ due: [selected] });
    const currentUpdatedAt = new Date(selected.updatedAt.getTime() + 1000);
    const currentScheduledFor = change === "rescheduled" ? new Date(Date.now() + 60_000) : selected.scheduledFor;
    prismaMock.post.updateMany.mockImplementation(async ({ where }) => ({
      count:
        where.updatedAt?.getTime() === currentUpdatedAt.getTime() &&
        where.scheduledFor?.getTime() === currentScheduledFor.getTime()
          ? 1
          : 0,
    }));

    const result = await dispatchDueScheduledPosts();

    expect(result.processedPosts).toBe(0);
    expect(result.skippedPosts).toBe(1);
    expect(postToAccountsMock).not.toHaveBeenCalled();
    expect(prismaMock.post.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: selected.id,
          status: "scheduled",
          updatedAt: selected.updatedAt,
          scheduledFor: selected.scheduledFor,
        },
      }),
    );
  });

  it("does not auto-repost a snapshot changed after selection", async () => {
    const selected = dueRepost({
      id: "p1",
      accounts: [{ id: "a1", platform: "x" }],
      accountResults: toAccountResultsMap(successFor(["a1"])),
    });
    mockFindMany({ dueReposts: [selected] });
    prismaMock.post.updateMany.mockResolvedValue({ count: 0 });

    const result = await dispatchDueScheduledPosts();

    expect(result.processedReposts).toBe(0);
    expect(repostToAccountsMock).not.toHaveBeenCalled();
    expect(prismaMock.post.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: selected.id,
          status: "published",
          repostStatus: "scheduled",
          updatedAt: selected.updatedAt,
          repostDueAt: selected.repostDueAt,
        },
      }),
    );
  });

  it("only emits recovery webhooks for posts this run actually recovered", async () => {
    mockFindMany({
      stale: [
        { id: "recovered", userId: "u1", message: "stuck" },
        { id: "completed-elsewhere", userId: "u1", message: "already published" },
      ],
    });
    prismaMock.post.updateMany.mockImplementation(async ({ where }) => ({ count: where.id === "recovered" ? 1 : 0 }));

    const result = await dispatchDueScheduledPosts();

    expect(result.staleRecoveredPosts).toBe(1);
    expect(dispatchPostWebhooks).toHaveBeenCalledTimes(1);
    expect(dispatchPostWebhooks).toHaveBeenCalledWith(
      "u1",
      "post.failed",
      expect.objectContaining({ id: "recovered" }),
    );
    expect(prismaMock.post.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "completed-elsewhere", status: "pending", updatedAt: { lt: expect.any(Date) } },
      }),
    );
  });

  it("rechecks the stale cutoff when recovering reposts", async () => {
    mockFindMany({ staleReposts: [{ id: "r1" }] });
    prismaMock.post.updateMany.mockResolvedValue({ count: 0 });
    const result = await dispatchDueScheduledPosts();
    expect(result.staleRecoveredReposts).toBe(0);
    expect(prismaMock.post.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ["r1"] }, repostStatus: "pending", updatedAt: { lt: expect.any(Date) } },
      }),
    );
  });

  it("returns an empty result when no posts are due", async () => {
    const result = await dispatchDueScheduledPosts();
    expect(dispatchDisconnectNotifications).toHaveBeenCalledTimes(1);

    expect(result.processedPosts).toBe(0);
    expect(result.publishedPosts).toBe(0);
    expect(result.failedPosts).toBe(0);
    expect(result.skippedPosts).toBe(0);
    expect(result.processedReposts).toBe(0);
    expect(result.completedReposts).toBe(0);
    expect(result.failedReposts).toBe(0);
    expect(result.skippedReposts).toBe(0);
    expect(postToAccountsMock).not.toHaveBeenCalled();
    expect(repostToAccountsMock).not.toHaveBeenCalled();
  });

  it("still sweeps disconnect emails when post dispatch fails", async () => {
    jest.mocked(prisma.publishAttempt.deleteMany).mockRejectedValueOnce(new Error("post infrastructure failed"));
    await expect(dispatchDueScheduledPosts()).rejects.toThrow("post infrastructure failed");
    expect(dispatchDisconnectNotifications).toHaveBeenCalledTimes(1);
  });

  it("recovers stale pending posts and reports the count", async () => {
    mockFindMany({
      stale: [
        { id: "s1", userId: "u1", message: "stuck 1" },
        { id: "s2", userId: "u1", message: "stuck 2" },
        { id: "s3", userId: "u2", message: "stuck 3" },
      ],
    });

    const result = await dispatchDueScheduledPosts();

    expect(result.staleRecoveredPosts).toBe(3);
  });

  it("recovers stale pending reposts and reports the count", async () => {
    mockFindMany({
      staleReposts: [{ id: "r1" }, { id: "r2" }],
    });

    const result = await dispatchDueScheduledPosts();

    expect(result.staleRecoveredReposts).toBe(2);
  });

  it("publishes claimed posts and skips posts another run already claimed", async () => {
    mockFindMany({
      due: [
        duePost({ id: "p1", accounts: [{ id: "a1", platform: "x" }] }),
        duePost({ id: "p2", accounts: [{ id: "a2", platform: "x" }] }),
      ],
    });
    mockUpdateMany({ claims: { p1: 1, p2: 0 } });
    postToAccountsMock.mockResolvedValue(successFor(["a1"]));

    const result = await dispatchDueScheduledPosts();

    expect(postToAccountsMock).toHaveBeenCalledTimes(1);
    expect(result.processedPosts).toBe(1);
    expect(result.publishedPosts).toBe(1);
    expect(result.skippedPosts).toBe(1);
    expect(prismaMock.post.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "p1" },
        data: expect.objectContaining({ status: "published" }),
      }),
    );
  });

  it("remeasures and rejects invalid media before dispatching a scheduled post", async () => {
    const media = [
      {
        id: "media-1",
        url: "https://cdn.example.com/oversized.png",
        type: "image" as const,
        filename: "oversized.png",
        size: 0,
      },
    ];
    mockFindMany({
      due: [duePost({ id: "p1", media, accounts: [{ id: "a1", platform: "x" }] })],
    });
    validatePostForAccountsMock.mockResolvedValue({
      platforms: ["x"],
      results: [],
      summary: {
        errors: [
          {
            platform: "x",
            severity: "error",
            code: "image_too_large",
            message: "X images cannot exceed 5 MB.",
          },
        ],
        warnings: [],
        isValid: false,
      },
      accounts: [{ id: "a1" }] as Awaited<ReturnType<typeof validatePostForAccounts>>["accounts"],
    });

    const result = await dispatchDueScheduledPosts();

    expect(validatePostForAccountsMock).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", media, accountIds: ["a1"] }),
    );
    expect(postToAccountsMock).not.toHaveBeenCalled();
    expect(result.failedPosts).toBe(1);
    expect(prismaMock.post.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "p1" },
        data: expect.objectContaining({
          status: "failed",
          errorMessage: "Scheduled post failed validation: X images cannot exceed 5 MB.",
          errorDetails: expect.objectContaining({ code: "SCHEDULED_PREFLIGHT_VALIDATION_FAILED" }),
        }),
      }),
    );
  });

  describe("workspace scope at dispatch", () => {
    const teamAccounts = ["t1", "t2", "t3", "t4", "t5"].map((id) => ({ id, platform: "x" }));

    // Mirrors the validator's lookup: accounts resolve only in their own scope
    // (`workspaceId ?? null`), so a scope mismatch drops them from the result.
    function scopeAwareValidator(accountScopes: Record<string, string | null>) {
      validatePostForAccountsMock.mockImplementation(async ({ accountIds, workspaceId }) => ({
        platforms: ["x"],
        results: [],
        summary: { errors: [], warnings: [], isValid: true },
        accounts: accountIds
          .filter((id) => accountScopes[id] === (workspaceId ?? null))
          .map((id) => ({ id })) as Awaited<ReturnType<typeof validatePostForAccounts>>["accounts"],
      }));
    }

    it("publishes a team delivery with still-linked team accounts in its workspace scope", async () => {
      scopeAwareValidator(Object.fromEntries(teamAccounts.map(({ id }) => [id, "ws-1"])));
      const workspaceReview = { post: { workspaceId: "ws-1" } };
      mockFindMany({ due: [duePost({ id: "team-delivery", accounts: teamAccounts, workspaceReview })] });
      postToAccountsMock.mockResolvedValue(successFor(teamAccounts.map(({ id }) => id)));

      const result = await dispatchDueScheduledPosts();

      expect(validatePostForAccountsMock).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: "user-1",
          workspaceId: "ws-1",
          accountIds: ["t1", "t2", "t3", "t4", "t5"],
        }),
      );
      expect(postToAccountsMock).toHaveBeenCalledTimes(1);
      expect(postToAccountsMock.mock.calls[0][3]).toEqual(["t1", "t2", "t3", "t4", "t5"]);
      expect(result.publishedPosts).toBe(1);
      expect(result.failedPosts).toBe(0);
    });

    it("keeps Personal posts in the Personal scope", async () => {
      scopeAwareValidator({ p1: null });
      mockFindMany({
        due: [duePost({ id: "personal", accounts: [{ id: "p1", platform: "x" }], workspaceReview: null })],
      });
      postToAccountsMock.mockResolvedValue(successFor(["p1"]));

      const result = await dispatchDueScheduledPosts();

      expect(validatePostForAccountsMock.mock.calls[0][0].workspaceId).toBeUndefined();
      expect(result.publishedPosts).toBe(1);
    });

    it("does not resolve team accounts for a post without a workspace link", async () => {
      scopeAwareValidator({ t1: "ws-1" });
      mockFindMany({ due: [duePost({ id: "unlinked", accounts: [{ id: "t1", platform: "x" }] })] });

      const result = await dispatchDueScheduledPosts();

      expect(postToAccountsMock).not.toHaveBeenCalled();
      expect(result.failedPosts).toBe(1);
      expect(prismaMock.post.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "unlinked" },
          data: expect.objectContaining({
            status: "failed",
            errorMessage: "One or more accounts for this scheduled post no longer exist.",
          }),
        }),
      );
    });

    it("still fails a team delivery whose account left the workspace", async () => {
      scopeAwareValidator({ t1: "ws-1", t2: "ws-other" });
      mockFindMany({
        due: [
          duePost({
            id: "team-delivery",
            accounts: [
              { id: "t1", platform: "x" },
              { id: "t2", platform: "x" },
            ],
            workspaceReview: { post: { workspaceId: "ws-1" } },
          }),
        ],
      });

      const result = await dispatchDueScheduledPosts();

      expect(postToAccountsMock).not.toHaveBeenCalled();
      expect(result.failedPosts).toBe(1);
    });

    describe("disconnected team destinations", () => {
      const workspaceReview = { post: { workspaceId: "ws-1" } };
      const overrides = (...ids: string[]) => Object.fromEntries(ids.map((id) => [id, { message: "hello" }]));
      const expectFailedUnsent = (postId: string) => {
        expect(postToAccountsMock).not.toHaveBeenCalled();
        expect(prismaMock.post.update).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { id: postId },
            data: expect.objectContaining({
              status: "failed",
              errorMessage: "One or more accounts for this scheduled post no longer exist.",
            }),
          }),
        );
        expect(prismaMock.post.update).not.toHaveBeenCalledWith(
          expect.objectContaining({ data: expect.objectContaining({ status: "published" }) }),
        );
      };

      it("fails before sending when every destination was disconnected", async () => {
        mockFindMany({
          due: [duePost({ id: "team", accounts: [], accountOverrides: overrides("gone"), workspaceReview })],
        });

        const result = await dispatchDueScheduledPosts();

        expect(result.failedPosts).toBe(1);
        expectFailedUnsent("team");
      });

      it("publishes to connected accounts and fails only the disconnected one", async () => {
        const variants = [
          { accountId: "t1", platform: "x" },
          { accountId: "gone", platform: "linkedin" },
        ];
        const team = duePost({
          id: "team",
          accounts: [{ id: "t1", platform: "x" }],
          accountOverrides: overrides("t1", "gone"),
          workspaceReview: { ...workspaceReview, snapshot: { variants } },
        });
        mockFindMany({ due: [team] });
        postToAccountsMock.mockResolvedValue(successFor(["t1"]));

        const result = await dispatchDueScheduledPosts();

        expect(postToAccountsMock.mock.calls[0][3]).toEqual(["t1"]);
        expect(result.failedPosts).toBe(1);
        const failedUpdate = prismaMock.post.update.mock.calls.find(([args]) => args.data.status === "failed");
        expect(failedUpdate?.[0].data).toMatchObject({
          errorMessage: "One or more accounts for this scheduled post no longer exist.",
          accountResults: {
            t1: expect.objectContaining({ success: true }),
            gone: expect.objectContaining({ success: false, error: "ACCOUNT_NOT_FOUND", platform: "linkedin" }),
          },
        });
      });

      it("still requeues a rate-limited account when another one was disconnected", async () => {
        mockFindMany({
          due: [
            duePost({
              id: "team",
              accounts: [{ id: "t1", platform: "x" }],
              accountOverrides: overrides("t1", "gone"),
              workspaceReview,
            }),
          ],
        });
        postToAccountsMock.mockResolvedValue([
          { accountId: "t1", platform: "x", success: false, error: "LOCAL_RATE_LIMIT", message: "Later" },
        ]);

        await dispatchDueScheduledPosts();

        const statuses = prismaMock.post.update.mock.calls.map(([args]) => args.data.status).filter(Boolean);
        expect(statuses.at(-1)).toBe("scheduled");
        expect(statuses).not.toContain("failed");
      });

      it("does not count a disconnected destination that already published as unsent", async () => {
        mockFindMany({
          due: [
            duePost({
              id: "team",
              accounts: [{ id: "t2", platform: "x" }],
              accountOverrides: overrides("t1", "t2"),
              accountResults: toAccountResultsMap(successFor(["t1"])),
              workspaceReview,
            }),
          ],
        });
        postToAccountsMock.mockResolvedValue(successFor(["t2"]));

        const result = await dispatchDueScheduledPosts();

        expect(postToAccountsMock.mock.calls[0][3]).toEqual(["t2"]);
        expect(result.publishedPosts).toBe(1);
      });

      it("reports a disconnected destination even when the only linked account is paused", async () => {
        mockFindMany({
          due: [
            duePost({
              id: "team",
              accounts: [{ id: "tk", platform: "tiktok" }],
              accountOverrides: overrides("tk", "gone"),
              workspaceReview,
            }),
          ],
        });
        jest
          .mocked(prisma.tikTokUploadPause.findMany)
          .mockResolvedValueOnce([
            { accountId: "tk", code: "spam_risk_too_many_pending_share", resumeAt: null },
          ] as never);

        const result = await dispatchDueScheduledPosts();

        expect(result.failedPosts).toBe(1);
        expectFailedUnsent("team");
      });

      it.each([
        { kind: "Personal posts", team: false },
        { kind: "legacy team rows without destination keys", team: true },
      ])("keeps existing handling for $kind", async ({ team }) => {
        mockFindMany({
          due: [
            duePost({
              id: "existing",
              accounts: [{ id: "a1", platform: "x" }],
              accountOverrides: team ? null : overrides("a1", "gone"),
              workspaceReview: team ? workspaceReview : null,
            }),
          ],
        });
        postToAccountsMock.mockResolvedValue(successFor(["a1"]));

        const result = await dispatchDueScheduledPosts();

        expect(postToAccountsMock.mock.calls[0][3]).toEqual(["a1"]);
        expect(result.publishedPosts).toBe(1);
      });

      it("records a destination that vanished after preflight as unsent", async () => {
        mockFindMany({
          due: [
            duePost({
              id: "team",
              accounts: [
                { id: "t1", platform: "x" },
                { id: "t2", platform: "x" },
              ],
              accountOverrides: overrides("t1", "t2"),
              workspaceReview,
            }),
          ],
        });
        postToAccountsMock.mockResolvedValue(successFor(["t1"]));

        const result = await dispatchDueScheduledPosts();

        expect(result.failedPosts).toBe(1);
        const failedUpdate = prismaMock.post.update.mock.calls.find(([args]) => args.data.status === "failed");
        expect(failedUpdate?.[0].data).toMatchObject({
          status: "failed",
          errorMessage: "One or more accounts for this scheduled post no longer exist.",
          accountResults: {
            t1: expect.objectContaining({ success: true }),
            t2: expect.objectContaining({ success: false, error: "ACCOUNT_NOT_FOUND" }),
          },
        });
      });
    });
  });

  it("records an expired-trial billing stop as blocked instead of an operational failure", async () => {
    mockFindMany({ due: [duePost({ id: "trial-post", accounts: [{ id: "a1", platform: "x" }] })] });
    prismaMock.user.findUnique.mockResolvedValue({
      email: "trial@example.com",
      subscription: null,
      complimentaryAccess: null,
      freeTrial: {
        startsAt: new Date("2026-08-01T00:00:00.000Z"),
        expiresAt: new Date("2026-08-08T00:00:00.000Z"),
        bonusPostsPerPlatform: 0,
      },
    });

    const result = await dispatchDueScheduledPosts();

    expect(postToAccountsMock).not.toHaveBeenCalled();
    expect(result.postResults).toEqual([
      expect.objectContaining({ postId: "trial-post", success: false, status: "blocked" }),
    ]);
    expect(result.failedPosts).toBe(0);
    expect(result.blockedPosts).toBe(1);
    expect(prismaMock.post.update).toHaveBeenCalledWith({
      where: { id: "trial-post" },
      data: expect.objectContaining({
        status: "failed",
        errorMessage: "Your free trial has ended. Choose a plan to keep using SimplePost.",
        errorDetails: {
          code: "BILLING_ACCESS_REQUIRED",
          reason: "billing_access_required",
        },
      }),
    });
    expect(dispatchPostWebhooks).toHaveBeenCalledWith(
      "user-1",
      "post.failed",
      expect.objectContaining({ id: "trial-post" }),
    );
  });

  it("defers scheduled posts while one of their providers is disabled", async () => {
    mockFindMany({
      due: [duePost({ id: "p1", accounts: [{ id: "a1", platform: "forem" }] })],
    });
    isSocialPlatformEnabledMock.mockImplementation((platform) => platform !== "forem");

    const result = await dispatchDueScheduledPosts();

    expect(postToAccountsMock).not.toHaveBeenCalled();
    expect(result.processedPosts).toBe(0);
    expect(result.skippedPosts).toBe(1);
    expect(prismaMock.post.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: "p1", status: "scheduled" }) }),
    );
  });

  it("defers a scheduled quote until its source post is published", async () => {
    mockFindMany({
      due: [
        duePost({
          id: "quote-1",
          quotePostId: "source-1",
          quotePost: { status: "scheduled" },
          accounts: [{ id: "a1", platform: "x" }],
        }),
      ],
    });

    const result = await dispatchDueScheduledPosts();

    expect(postToAccountsMock).not.toHaveBeenCalled();
    expect(result.processedPosts).toBe(0);
    expect(result.skippedPosts).toBe(1);
  });

  it("publishes a due source before its quote in the same dispatch run", async () => {
    mockFindMany({
      due: [
        duePost({
          id: "quote-1",
          quotePostId: "source-1",
          quotePost: { status: "scheduled" },
          accounts: [{ id: "quote-account", platform: "x" }],
        }),
        duePost({
          id: "source-1",
          accounts: [{ id: "source-account", platform: "x" }],
        }),
      ],
    });
    prismaMock.post.findFirst.mockResolvedValue({
      status: "published",
      accounts: [{ id: "source-account", platform: "x" }],
      accountResults: toAccountResultsMap([
        { accountId: "source-account", platform: "x", success: true, postId: "source-tweet" },
      ]),
    });
    const publishOrder: string[] = [];
    postToAccountsMock.mockImplementation(
      async (_userId: string, _message: string, _media: unknown[], accountIds: string[]) => {
        publishOrder.push(accountIds[0]);
        return successFor(accountIds);
      },
    );

    const result = await dispatchDueScheduledPosts();

    expect(publishOrder).toEqual(["source-account", "quote-account"]);
    expect(result.processedPosts).toBe(2);
    expect(result.publishedPosts).toBe(2);
  });

  it("does not claim a quote when another run claimed its due source first", async () => {
    mockFindMany({
      due: [
        duePost({ id: "source-1", accounts: [{ id: "source-account", platform: "x" }] }),
        duePost({
          id: "quote-1",
          quotePostId: "source-1",
          quotePost: { status: "scheduled" },
          accounts: [{ id: "quote-account", platform: "x" }],
        }),
      ],
    });
    mockUpdateMany({ claims: { "source-1": 0, "quote-1": 1 } });

    const result = await dispatchDueScheduledPosts();

    expect(postToAccountsMock).not.toHaveBeenCalled();
    expect(result.processedPosts).toBe(0);
    expect(result.skippedPosts).toBe(2);
    expect(prismaMock.post.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: "quote-1" }) }),
    );
  });

  it("resolves platform targets when dispatching a quote", async () => {
    mockFindMany({
      due: [
        duePost({
          id: "quote-1",
          quotePostId: "source-1",
          quotePost: { status: "published" },
          accounts: [{ id: "a1", platform: "x" }],
        }),
      ],
    });
    prismaMock.post.findFirst.mockResolvedValue({
      status: "published",
      accounts: [{ id: "a1", platform: "x" }],
      accountResults: toAccountResultsMap([{ accountId: "a1", platform: "x", success: true, postId: "source-tweet" }]),
    });
    postToAccountsMock.mockResolvedValue(successFor(["a1"]));

    await dispatchDueScheduledPosts();

    expect(postToAccountsMock).toHaveBeenCalledWith(
      "user-1",
      "hello",
      [],
      ["a1"],
      undefined,
      undefined,
      undefined,
      [expect.objectContaining({ accountId: "a1", postId: "source-tweet" })],
      undefined,
      expect.objectContaining({ postId: "quote-1", source: "scheduler" }),
      undefined,
      undefined,
    );
  });

  it("quotes successful platform results from a partially failed source", async () => {
    mockFindMany({
      due: [
        duePost({
          id: "quote-1",
          quotePostId: "source-1",
          quotePost: { status: "failed" },
          accounts: [{ id: "a1", platform: "x" }],
        }),
      ],
    });
    prismaMock.post.findFirst.mockResolvedValue({
      status: "failed",
      accounts: [{ id: "a1", platform: "x" }],
      accountResults: toAccountResultsMap([
        { accountId: "a1", platform: "x", success: true, postId: "successful-source-tweet" },
      ]),
    });
    postToAccountsMock.mockResolvedValue(successFor(["a1"]));

    const result = await dispatchDueScheduledPosts();

    expect(postToAccountsMock).toHaveBeenCalledWith(
      "user-1",
      "hello",
      [],
      ["a1"],
      undefined,
      undefined,
      undefined,
      [expect.objectContaining({ accountId: "a1", postId: "successful-source-tweet" })],
      undefined,
      expect.objectContaining({ postId: "quote-1", source: "scheduler" }),
      undefined,
      undefined,
    );
    expect(result.publishedPosts).toBe(1);
  });

  it("dispatches due reposts for successful repost-capable account results", async () => {
    mockFindMany({
      dueReposts: [
        dueRepost({
          id: "p1",
          accounts: [{ id: "a1", platform: "x" }],
          accountResults: toAccountResultsMap([{ accountId: "a1", platform: "x", success: true, postId: "tweet-1" }]),
        }),
      ],
    });
    repostToAccountsMock.mockResolvedValue(successFor(["a1"]));

    const result = await dispatchDueScheduledPosts();

    expect(repostToAccountsMock).toHaveBeenCalledWith(
      "user-1",
      [expect.objectContaining({ accountId: "a1", postId: "tweet-1" })],
      undefined,
      { content: "hello", postId: "p1", source: "scheduler" },
    );
    expect(result.processedReposts).toBe(1);
    expect(result.completedReposts).toBe(1);
    expect(prismaMock.post.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "p1" },
        data: expect.objectContaining({ repostStatus: "completed" }),
      }),
    );
  });

  it("publishes only to accounts without a recorded success", async () => {
    mockFindMany({
      due: [
        duePost({
          id: "p1",
          accounts: [
            { id: "a1", platform: "x" },
            { id: "a2", platform: "telegram" },
          ],
          accountResults: toAccountResultsMap([{ accountId: "a1", platform: "x", success: true, postId: "1" }]),
        }),
      ],
    });
    postToAccountsMock.mockResolvedValue(successFor(["a2"], "telegram"));

    const result = await dispatchDueScheduledPosts();

    expect(postToAccountsMock).toHaveBeenCalledTimes(1);
    expect(postToAccountsMock.mock.calls[0][3]).toEqual(["a2"]);
    expect(result.publishedPosts).toBe(1);
  });

  it("marks a post published without publishing when every account already succeeded", async () => {
    mockFindMany({
      due: [
        duePost({
          id: "p1",
          accounts: [{ id: "a1", platform: "x" }],
          accountResults: toAccountResultsMap([{ accountId: "a1", platform: "x", success: true, postId: "1" }]),
        }),
      ],
    });

    const result = await dispatchDueScheduledPosts();

    expect(postToAccountsMock).not.toHaveBeenCalled();
    expect(result.publishedPosts).toBe(1);
    expect(prismaMock.post.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "p1" },
        data: expect.objectContaining({ status: "published" }),
      }),
    );
  });

  it("marks a post failed and records per-account results on partial failure", async () => {
    mockFindMany({
      due: [
        duePost({
          id: "p1",
          accounts: [
            { id: "a1", platform: "x" },
            { id: "a2", platform: "telegram" },
          ],
        }),
      ],
    });
    postToAccountsMock.mockResolvedValue([
      { accountId: "a1", platform: "x", success: true, postId: "1" },
      { accountId: "a2", platform: "telegram", success: false, error: "API_ERROR", message: "boom" },
    ]);

    const result = await dispatchDueScheduledPosts();

    expect(result.failedPosts).toBe(1);
    const updateData = prismaMock.post.update.mock.calls[0][0].data;
    expect(updateData.status).toBe("failed");
    expect(updateData.accountResults).toMatchObject({
      a1: expect.objectContaining({ success: true }),
      a2: expect.objectContaining({ success: false }),
    });
  });

  it("defers posts beyond the per-platform rate budget", async () => {
    mockFindMany({
      due: [
        duePost({ id: "p1", accounts: [{ id: "a1", platform: "x" }] }),
        duePost({ id: "p2", accounts: [{ id: "a2", platform: "x" }] }),
      ],
    });
    // 14 of 15 per-minute slots already used: only one post fits.
    jest.mocked(prisma.publishAttempt.count).mockResolvedValue(14);
    postToAccountsMock.mockResolvedValue(successFor(["a1"]));

    const result = await dispatchDueScheduledPosts();

    expect(postToAccountsMock).toHaveBeenCalledTimes(1);
    expect(result.processedPosts).toBe(1);
    expect(result.skippedPosts).toBe(1);
    const xSummary = result.platformSummary.find((entry) => entry.platform === "x");
    expect(xSummary?.queued).toBe(1);
  });

  it("accounts for thread segments in the rate budget on thread-capable platforms", async () => {
    mockFindMany({
      due: [
        duePost({
          id: "p1",
          accounts: [{ id: "a1", platform: "x" }],
          // Root + 5 segments = 6 slots on a thread-capable platform.
          thread: [{}, {}, {}, {}, {}],
        }),
      ],
    });
    // Only 5 slots left -> the 6-slot thread does not fit.
    jest.mocked(prisma.publishAttempt.count).mockResolvedValue(10);

    const result = await dispatchDueScheduledPosts();

    expect(postToAccountsMock).not.toHaveBeenCalled();
    expect(result.skippedPosts).toBe(1);
  });
});

jest.mock("@/lib/utils/storage-lifecycle", () => ({ collectUnusedStorage: jest.fn().mockResolvedValue(undefined) }));

it("counts separate accounts on one platform in the thread budget", async () => {
  mockFindMany({
    due: [
      duePost({
        id: "multi",
        accounts: [
          { id: "a1", platform: "x" },
          { id: "a2", platform: "twitter" },
        ],
        thread: [{}, {}],
      }),
    ],
  });
  jest.mocked(prisma.publishAttempt.count).mockResolvedValue(10);
  const result = await dispatchDueScheduledPosts();
  expect(postToAccountsMock).not.toHaveBeenCalled();
  expect(result.skippedPosts).toBe(1);
});

it("uses an account's thread override rather than the shared thread cost", async () => {
  mockFindMany({
    due: [
      duePost({
        id: "overridden",
        accounts: [{ id: "a1", platform: "x" }],
        thread: [],
        accountOverrides: { a1: { thread: [{}, {}, {}, {}, {}] } },
      }),
    ],
  });
  jest.mocked(prisma.publishAttempt.count).mockResolvedValue(10);
  await dispatchDueScheduledPosts();
  expect(postToAccountsMock).not.toHaveBeenCalled();
});

it("deducts successful checkpoints when estimating a partial retry", async () => {
  mockFindMany({
    due: [duePost({ id: "partial", accounts: [{ id: "a1", platform: "x" }], thread: [{}, {}, {}, {}, {}] })],
  });
  jest.mocked(prisma.publishAttempt.count).mockResolvedValue(14);
  jest
    .mocked(prisma.publishCheckpoint.findMany)
    .mockResolvedValue(Array.from({ length: 5 }, (_, segment) => ({ accountId: "a1", segment })) as never);
  postToAccountsMock.mockResolvedValue(successFor(["a1"]));
  await dispatchDueScheduledPosts();
  expect(postToAccountsMock).toHaveBeenCalledTimes(1);
});

it("reschedules a partial thread when another process consumes the remaining capacity", async () => {
  mockFindMany({ due: [duePost({ id: "limited", accounts: [{ id: "a1", platform: "x" }] })] });
  postToAccountsMock.mockResolvedValue([
    {
      accountId: "a1",
      platform: "x",
      success: false,
      error: "LOCAL_RATE_LIMIT",
      threadResults: [
        { index: 0, success: true, postId: "saved-root" },
        { index: 1, success: false, error: "LOCAL_RATE_LIMIT" },
      ],
    },
  ]);
  const result = await dispatchDueScheduledPosts();
  expect(result.failedPosts).toBe(0);
  expect(prismaMock.post.update).toHaveBeenCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({
        status: "scheduled",
        scheduledFor: expect.any(Date),
        threadResults: { a1: expect.arrayContaining([expect.objectContaining({ postId: "saved-root" })]) },
      }),
    }),
  );
  expect(dispatchPostWebhooks).not.toHaveBeenCalledWith(expect.anything(), "post.failed", expect.anything());
});

it("parks a TikTok inbox backlog without validating, uploading or failing every queued post", async () => {
  mockFindMany({ due: [duePost({ id: "paused-tiktok", accounts: [{ id: "a1", platform: "tiktok" }] })] });
  jest
    .mocked(prisma.tikTokUploadPause.findMany)
    .mockResolvedValueOnce([{ accountId: "a1", code: "spam_risk_too_many_pending_share", resumeAt: null }] as never);
  const result = await dispatchDueScheduledPosts();
  expect(postToAccountsMock).not.toHaveBeenCalled();
  expect(validatePostForAccounts).not.toHaveBeenCalled();
  expect(result.failedPosts).toBe(0);
  expect(prismaMock.post.update).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { id: "paused-tiktok" },
      data: expect.objectContaining({ status: "scheduled", tiktokPaused: true }),
    }),
  );
});

it("dispatches an approved original through the account pause and retains approval on minute deferral", async () => {
  mockFindMany({
    due: [duePost({ id: "approved-tiktok", accounts: [{ id: "a1", platform: "tiktok" }], tiktokRetryApproved: true })],
  });
  jest
    .mocked(prisma.tikTokUploadPause.findMany)
    .mockResolvedValueOnce([{ accountId: "a1", code: "spam_risk_too_many_pending_share", resumeAt: null }] as never);
  postToAccountsMock.mockResolvedValue([
    { accountId: "a1", platform: "tiktok", success: false, error: "LOCAL_RATE_LIMIT" },
  ]);
  await dispatchDueScheduledPosts();
  expect(postToAccountsMock.mock.calls[0][3]).toEqual(["a1"]);
  expect(postToAccountsMock.mock.calls[0][10]).toBe(true);
  expect(prismaMock.post.update).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { id: "approved-tiktok" },
      data: expect.objectContaining({ status: "scheduled", tiktokRetryApproved: true }),
    }),
  );
});

it.each([
  { count: 0, error: "PUBLISH_REJECTED", details: { phase: "status", status: "FAILED", code: "photo_pull_failed" } },
  { count: 2, error: "PUBLISH_REJECTED", details: { phase: "status", status: "FAILED", code: "photo_pull_failed" } },
  { count: 3, error: "PUBLISH_REJECTED", details: { phase: "status", status: "FAILED", code: "photo_pull_failed" } },
  { count: 0, error: "PREPARATION_ERROR", details: { code: "media_unavailable", name: "MediaInspectionError" } },
  { count: 3, error: "PREPARATION_ERROR", details: { code: "media_unavailable", name: "MediaInspectionError" } },
])(
  "uses the shared TikTok retry budget for $details.code at count $count and skips successful accounts",
  async ({ count, error, details }) => {
    mockFindMany({
      due: [
        duePost({
          id: "processing-retry",
          accounts: [
            { id: "a1", platform: "instagram" },
            { id: "a2", platform: "tiktok" },
          ],
          accountResults: {
            a1: { accountId: "a1", platform: "instagram", success: true, postId: "already-published" },
          },
          errorDetails: { tiktokProcessingRetryCount: count },
        }),
      ],
    });
    postToAccountsMock.mockResolvedValue([
      {
        accountId: "a2",
        platform: "tiktok",
        success: false,
        error,
        details,
      },
    ]);
    const result = await dispatchDueScheduledPosts();
    expect(postToAccountsMock.mock.calls[0][3]).toEqual(["a2"]);
    expect(result.failedPosts).toBe(count === 3 ? 1 : 0);
    expect(prismaMock.post.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "processing-retry" },
        data: expect.objectContaining({
          status: count === 3 ? "failed" : "scheduled",
          accountResults: expect.objectContaining({
            a1: expect.objectContaining({ success: true, postId: "already-published" }),
          }),
          ...(count < 3 ? { errorDetails: expect.objectContaining({ tiktokProcessingRetryCount: count + 1 }) } : {}),
        }),
      }),
    );
    if (count < 3)
      expect(dispatchPostWebhooks).not.toHaveBeenCalledWith(expect.anything(), "post.failed", expect.anything());
  },
);

it("allows a thread larger than one rate window to start making progress", async () => {
  mockFindMany({
    due: [
      duePost({ id: "long", accounts: [{ id: "a1", platform: "x" }], thread: Array.from({ length: 20 }, () => ({})) }),
    ],
  });
  postToAccountsMock.mockResolvedValue(successFor(["a1"]));
  await dispatchDueScheduledPosts();
  expect(postToAccountsMock).toHaveBeenCalledTimes(1);
});

it.each([0, 2, 3])("retries Instagram processing failures with a persisted budget of %i", async (count) => {
  const published = { accountId: "a1", platform: "x", success: true, postId: "already-published" };
  mockFindMany({
    due: [
      duePost({
        id: "instagram-retry",
        accounts: [
          { id: "a1", platform: "x" },
          { id: "a2", platform: "instagram" },
        ],
        accountResults: { a1: published },
        errorDetails: { instagramProcessingRetryCount: count },
      }),
    ],
  });
  postToAccountsMock.mockResolvedValue([
    {
      accountId: "a2",
      platform: "instagram",
      success: false,
      error: "PREPARATION_ERROR",
      details: { phase: "processing", statusCode: "ERROR", containerId: "failed-container" },
    },
  ]);
  const result = await dispatchDueScheduledPosts();
  expect(postToAccountsMock.mock.calls[0][3]).toEqual(["a2"]);
  expect(result.failedPosts).toBe(count === 3 ? 1 : 0);
  expect(prismaMock.post.update).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { id: "instagram-retry" },
      data: expect.objectContaining({
        status: count === 3 ? "failed" : "scheduled",
        accountResults: expect.objectContaining({ a1: published }),
        errorDetails: expect.objectContaining({ instagramProcessingRetryCount: Math.min(count + 1, 3) }),
      }),
    }),
  );
  if (count < 3) {
    expect(dispatchPostWebhooks).not.toHaveBeenCalledWith(expect.anything(), "post.failed", expect.anything());
  } else {
    expect(dispatchPostWebhooks).toHaveBeenCalledWith(
      "user-1",
      "post.failed",
      expect.objectContaining({ id: "instagram-retry" }),
    );
  }
});

it("keeps an already successful thread's results when the remaining TikTok retry completes", async () => {
  const threadResults = {
    a1: [
      { index: 0, success: true, postId: "x-root" },
      { index: 1, success: true, postId: "x-reply" },
    ],
  };
  mockFindMany({
    due: [
      duePost({
        id: "partial-tiktok",
        accounts: [
          { id: "a1", platform: "x" },
          { id: "a2", platform: "tiktok" },
        ],
        accountResults: toAccountResultsMap(successFor(["a1"])),
        threadResults,
      }),
    ],
  });
  postToAccountsMock.mockResolvedValue(successFor(["a2"], "tiktok"));
  await dispatchDueScheduledPosts();
  expect(postToAccountsMock.mock.calls[0][3]).toEqual(["a2"]);
  expect(prismaMock.post.update).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { id: "partial-tiktok" },
      data: expect.objectContaining({ status: "published", threadResults }),
    }),
  );
});

it("publishes due posts while storage collection is still waiting for its provider", async () => {
  let finishCollection!: () => void;
  let reportPublished!: () => void;
  const published = new Promise<void>((resolve) => {
    reportPublished = resolve;
  });
  jest.mocked(collectUnusedStorage).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishCollection = resolve;
      }),
  );
  mockFindMany({ due: [duePost({ id: "during-collection", accounts: [{ id: "a1", platform: "x" }] })] });
  postToAccountsMock.mockImplementationOnce(async () => {
    reportPublished();
    return successFor(["a1"]);
  });
  const dispatch = dispatchDueScheduledPosts();
  await published;
  expect(postToAccountsMock).toHaveBeenCalledTimes(1);
  finishCollection();
  const result = await dispatch;
  expect(result.publishedPosts).toBe(1);
});

it("executes an immediate first comment after publishing a scheduled post", async () => {
  mockFindMany({
    due: [
      duePost({
        id: "post-immediate-fc",
        accounts: [{ id: "a1", platform: "x" }],
        firstCommentEnabled: true,
        firstCommentText: "Immediate follow-up link",
        firstCommentDelayMinutes: 0,
      }),
    ],
  });
  postToAccountsMock.mockResolvedValue(successFor(["a1"], "x"));
  commentOnAccountsMock.mockResolvedValue([
    { accountId: "a1", platform: "x", success: true, postId: "reply-1", postUrl: "https://x.com/u/status/reply-1" },
  ]);

  const result = await dispatchDueScheduledPosts();
  expect(result.publishedPosts).toBe(1);
  expect(commentOnAccountsMock).toHaveBeenCalledWith(
    "user-1",
    "Immediate follow-up link",
    [expect.objectContaining({ accountId: "a1", postId: "post-a1" })],
    undefined,
    expect.objectContaining({ postId: "post-immediate-fc" }),
  );
  expect(prismaMock.post.update).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { id: "post-immediate-fc" },
      data: expect.objectContaining({
        firstCommentStatus: "completed",
      }),
    }),
  );
});

it("schedules a delayed first comment when delayMinutes > 0 on a published scheduled post", async () => {
  mockFindMany({
    due: [
      duePost({
        id: "post-delayed-fc",
        accounts: [{ id: "a1", platform: "x" }],
        firstCommentEnabled: true,
        firstCommentText: "Delayed follow-up",
        firstCommentDelayMinutes: 30,
      }),
    ],
  });
  postToAccountsMock.mockResolvedValue(successFor(["a1"], "x"));

  const result = await dispatchDueScheduledPosts();
  expect(result.publishedPosts).toBe(1);
  expect(commentOnAccountsMock).not.toHaveBeenCalled();
  expect(prismaMock.post.update).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { id: "post-delayed-fc" },
      data: expect.objectContaining({
        status: "published",
        firstCommentStatus: "scheduled",
        firstCommentDueAt: expect.any(Date),
      }),
    }),
  );
});

it("dispatches due delayed first comments and marks them completed", async () => {
  mockFindMany({
    dueFirstComments: [
      duePost({
        id: "post-due-fc",
        accounts: [{ id: "a1", platform: "x" }],
        accountResults: toAccountResultsMap(successFor(["a1"], "x")),
        firstCommentEnabled: true,
        firstCommentText: "Due delayed comment",
        firstCommentDelayMinutes: 15,
        firstCommentDueAt: new Date("2026-09-01T11:15:00Z"),
        firstCommentStatus: "scheduled",
      }),
    ],
  });
  commentOnAccountsMock.mockResolvedValue([{ accountId: "a1", platform: "x", success: true, postId: "reply-due-1" }]);

  const result = await dispatchDueScheduledPosts();
  expect(result.completedFirstComments).toBe(1);
  expect(result.failedFirstComments).toBe(0);
  expect(commentOnAccountsMock).toHaveBeenCalledWith(
    "user-1",
    "Due delayed comment",
    [expect.objectContaining({ accountId: "a1", postId: "post-a1" })],
    undefined,
    expect.objectContaining({ postId: "post-due-fc" }),
  );
  expect(prismaMock.post.update).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { id: "post-due-fc" },
      data: expect.objectContaining({
        firstCommentStatus: "completed",
      }),
    }),
  );
});

it("recovers stale pending first comments as failed", async () => {
  mockFindMany({
    staleFirstComments: [{ id: "stale-fc-1" }],
  });

  const result = await dispatchDueScheduledPosts();
  expect(result.staleRecoveredFirstComments).toBe(1);
  expect(prismaMock.post.updateMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        id: { in: ["stale-fc-1"] },
        firstCommentStatus: "pending",
      }),
      data: expect.objectContaining({
        firstCommentStatus: "failed",
      }),
    }),
  );
});

it("resumes a Meta download timeout without reposting successful destinations or firing a failure webhook", async () => {
  const post = duePost({
    id: "meta-retry",
    accounts: [
      { id: "a1", platform: "facebook" },
      { id: "a2", platform: "threads" },
    ],
  });
  mockFindMany({ due: [post] });
  postToAccountsMock.mockResolvedValueOnce([
    ...successFor(["a1"], "facebook"),
    {
      accountId: "a2",
      platform: "threads",
      success: false,
      error: "PREPARATION_ERROR",
      details: {
        stage: "create_child",
        childIndex: 2,
        httpStatus: 400,
        error: { code: 1, error_subcode: 2_207_003, is_transient: false },
      },
    },
  ]);
  await dispatchDueScheduledPosts();
  const saved = prismaMock.post.update.mock.calls.find(([query]) => query.data.status === "scheduled")![0].data;
  expect(saved.errorDetails).toMatchObject({ retryAccountIds: ["a2"], metaDownloadRetryCount: 1 });
  expect(dispatchPostWebhooks).not.toHaveBeenCalled();
  mockFindMany({ due: [{ ...post, ...saved, scheduledFor: post.scheduledFor }] });
  postToAccountsMock.mockResolvedValueOnce(successFor(["a2"], "threads"));
  await dispatchDueScheduledPosts();
  expect(postToAccountsMock.mock.calls[1][3]).toEqual(["a2"]);
  expect(dispatchPostWebhooks).toHaveBeenCalledTimes(1);
  expect(dispatchPostWebhooks).toHaveBeenCalledWith(
    "user-1",
    "post.published",
    expect.objectContaining({
      accountResults: expect.objectContaining({
        a1: expect.objectContaining({ postId: "post-a1" }),
        a2: expect.objectContaining({ postId: "post-a2" }),
      }),
    }),
  );
});
