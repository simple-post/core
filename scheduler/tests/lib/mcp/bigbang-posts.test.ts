jest.mock("@/lib/youtube/api-access", () => ({
  ...jest.requireActual("@/lib/youtube/api-access"),
  externalPostListFilter: jest.fn(async () => ({})),
  assertSupportedAccounts: jest.fn(),
  assertSupportedPost: jest.fn(),
}));
import { PostsModel } from "@/lib/db";
import { listAccounts } from "@/lib/mcp/tools/accounts";
import {
  bigBangCreatePostOutputSchema,
  bigBangInspectPostsOutputSchema,
  bigBangUpdateScheduledPostOutputSchema,
  createPost,
  createPostOutputSchema,
  bigBangCreatePostSchema,
  inspectPosts,
  inspectPostsSchema,
  updateScheduledPost,
  bigBangUpdateScheduledPostSchema,
} from "@/lib/mcp/tools/posts";
import { ingestPostMedia } from "@/lib/media-ingestion";
import { postToAccounts } from "@/lib/posting";
import { computeNextSlotTimes } from "@/lib/posting-slots/next-slot";
import { prisma } from "@/lib/prisma";
import { requireBigBangScheduling } from "@/lib/scheduling/access";
import { ForbiddenError } from "@/lib/utils/errors";
import { validatePostForAccounts } from "@/lib/validation/sdk-validation";

jest.mock("@/lib/features", () => ({ hasFeature: jest.fn().mockResolvedValue(true) }));
jest.mock("@/lib/db", () => ({ PostsModel: jest.fn() }));
jest.mock("@/lib/media-ingestion", () => ({
  ingestPostMedia: jest.fn(async (_userId, input) => input),
}));
jest.mock("@/lib/prisma", () => ({ prisma: { $transaction: jest.fn(), connectedAccount: { findMany: jest.fn() } } }));
jest.mock("@/lib/mcp/tools/accounts", () => ({
  ...jest.requireActual("@/lib/mcp/tools/accounts"),
  listAccounts: jest.fn(),
}));
jest.mock("@/lib/billing/subscriptions", () => ({
  assertCanCreatePost: jest.fn(),
  getBillingStatus: jest.fn().mockResolvedValue({ accessType: "stripe", trial: null }),
  lockUserForQuota: jest.fn(),
  toBillingSocialAccounts: jest.fn(),
}));
jest.mock("@/lib/oauth/credential-health", () => ({
  getCredentialIssuesForPublishTime: jest.fn().mockResolvedValue([]),
}));
jest.mock("@/lib/quote/source", () => ({ validateQuoteSource: jest.fn(), assertNoUnresolvedQuotes: jest.fn() }));
jest.mock("@/lib/repost/settings", () => ({
  resolvePostRepostSettings: jest.fn().mockResolvedValue({ enabled: false, delayHours: 12 }),
  buildPublishedRepostState: jest.fn().mockReturnValue({ repostStatus: "not_applicable", repostDueAt: null }),
}));
jest.mock("@/lib/validation/sdk-validation", () => ({ validatePostForAccounts: jest.fn() }));
jest.mock("@/lib/webhooks", () => ({ dispatchPostWebhooks: jest.fn() }));
jest.mock("@/lib/utils/media-cleanup", () => ({ deleteMediaFiles: jest.fn() }));
jest.mock("@/lib/posting", () => ({
  postToAccounts: jest.fn(),
  getPostingSummary: jest.fn(),
}));
jest.mock("@/lib/scheduling/access", () => ({ requireBigBangScheduling: jest.fn().mockResolvedValue(undefined) }));
jest.mock("@/lib/categories/service", () => ({ assertPostCategory: jest.fn().mockResolvedValue(null) }));
jest.mock("@/lib/scheduling/workspace-scope", () => ({ resolveAccountsWorkspace: jest.fn().mockResolvedValue(null) }));
jest.mock("@/lib/posting-slots/next-slot", () => ({
  computeNextSlotTimes: jest.fn(),
  resolveSchedulingTimeZone: jest.fn(async (_userId: string, explicit?: string) => explicit ?? "Europe/Berlin"),
  resolveAssistantSlotTimeZone: jest.fn(async () => "Europe/Berlin"),
}));

const savePost = jest.fn();
const loadPost = jest.fn();
const updatePost = jest.fn();
const getScheduledPosts = jest.fn();
const getDraftPosts = jest.fn();
const ACCOUNTS = [
  { id: "x-1", platform: "x" },
  { id: "bluesky-1", platform: "bluesky" },
];
const FIRST = new Date("2099-01-05T09:00:00.000Z");
const SECOND = new Date("2099-01-05T10:00:00.000Z");
const CATEGORY = { id: "cat-1", name: "Promos", color: "blue" };

function validResult(accountIds: string[]) {
  const accounts = ACCOUNTS.filter((account) => accountIds.includes(account.id));
  return {
    accounts,
    platforms: accounts.map((account) => account.platform),
    results: accounts.map((account) => ({
      accountId: account.id,
      platform: account.platform,
      isValid: true,
      errors: [],
      warnings: [],
    })),
    summary: { isValid: true, errors: [], warnings: [] },
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  (ingestPostMedia as jest.Mock).mockImplementation(async (_userId, input) => input);
  (PostsModel as jest.Mock).mockImplementation(() => ({
    createPost: savePost,
    updatePost,
    getPostById: loadPost,
    getScheduledPosts,
    getDraftPosts,
  }));
  loadPost.mockReset();
  updatePost.mockReset();
  jest.mocked(requireBigBangScheduling).mockResolvedValue(undefined);
  jest.mocked(listAccounts).mockResolvedValue({
    accounts: ACCOUNTS.map((account) => ({
      accountId: account.id,
      platform: account.platform,
      username: account.id,
      displayName: account.id,
      credentialStatus: {
        state: "connected",
        severity: "ok",
        label: "Connected",
        message: "Connected",
        action: "none",
        expiresAt: "2099-01-01T00:00:00.000Z",
        refreshTokenExpiresAt: "2099-01-01T00:00:00.000Z",
      },
    })),
  } as never);
  (prisma.connectedAccount.findMany as jest.Mock).mockImplementation(async ({ where }) =>
    ACCOUNTS.filter((account) => where.id.in.includes(account.id)),
  );
  savePost.mockImplementation(async (post) => ({
    ...post,
    id: "post-1",
    ...(post.categoryId ? { category: CATEGORY } : {}),
  }));
  (prisma.$transaction as jest.Mock).mockImplementation(async (callback) => callback({}));
  (validatePostForAccounts as jest.Mock).mockImplementation(async ({ accountIds }) => validResult(accountIds));
  jest.mocked(computeNextSlotTimes).mockResolvedValue([
    { accountId: "x-1", platform: "x", scheduledFor: FIRST, source: "account" },
    { accountId: "bluesky-1", platform: "bluesky", scheduledFor: SECOND, source: "general" },
  ]);
});

describe("create_post with advanced scheduling", () => {
  it("schedules every platform into its next slot as ONE post with per-account times", async () => {
    const result = await createPost(
      "user-1",
      bigBangCreatePostSchema.parse({
        message: "Launch day",
        accountIds: ["x-1", "bluesky-1"],
        postingMode: "next_slot",
        categoryId: "cat-1",
        timeZone: "Europe/Berlin",
      }),
      undefined,
      { bigBangEnabled: true },
    );

    expect(computeNextSlotTimes).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        workspaceId: null,
        categoryId: "cat-1",
        accountIds: ["x-1", "bluesky-1"],
        timeZone: "Europe/Berlin",
      }),
    );
    expect(savePost).toHaveBeenCalledTimes(1);
    expect(savePost).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "scheduled",
        scheduledFor: FIRST,
        categoryId: "cat-1",
        accountSchedules: [
          { accountId: "x-1", scheduledFor: FIRST },
          { accountId: "bluesky-1", scheduledFor: SECOND },
        ],
      }),
      "user-1",
      {},
    );
    expect(postToAccounts).not.toHaveBeenCalled();
    expect(result.postingMode).toBe("schedule");
    expect(result.post).toMatchObject({
      id: "post-1",
      scheduledFor: FIRST.toISOString(),
      categoryId: "cat-1",
      category: CATEGORY,
      accountSchedules: [
        { accountId: "x-1", platform: "x", scheduledFor: FIRST.toISOString() },
        { accountId: "bluesky-1", platform: "bluesky", scheduledFor: SECOND.toISOString() },
      ],
    });
    expect(result.summary.scheduledCount).toBe(2);
    expect(result.nextSlot).toEqual({
      timeZone: "Europe/Berlin",
      platforms: [
        {
          platform: "x",
          scheduledFor: FIRST.toISOString(),
          localTime: "2099-01-05 10:00",
          source: "account",
          accountIds: ["x-1"],
        },
        {
          platform: "bluesky",
          scheduledFor: SECOND.toISOString(),
          localTime: "2099-01-05 11:00",
          source: "general",
          accountIds: ["bluesky-1"],
        },
      ],
    });
    expect(bigBangCreatePostOutputSchema.safeParse(result).success).toBe(true);
  });

  it("stores no per-account rows when every platform lands on the same time", async () => {
    jest.mocked(computeNextSlotTimes).mockResolvedValue([
      { accountId: "x-1", platform: "x", scheduledFor: FIRST, source: "general" },
      { accountId: "bluesky-1", platform: "bluesky", scheduledFor: FIRST, source: "general" },
    ]);

    const result = await createPost(
      "user-1",
      bigBangCreatePostSchema.parse({
        message: "Same time",
        accountIds: ["x-1", "bluesky-1"],
        postingMode: "next_slot",
      }),
      undefined,
      { bigBangEnabled: true },
    );

    const saved = savePost.mock.calls[0][0];
    expect(saved).not.toHaveProperty("accountSchedules");
    expect(saved.scheduledFor).toEqual(FIRST);
    expect(result.post.scheduledFor).toBe(FIRST.toISOString());
    expect(result.post.accountSchedules).toBeUndefined();
  });

  it("stores explicit per-account times and derives scheduledFor from the earliest", async () => {
    const result = await createPost(
      "user-1",
      bigBangCreatePostSchema.parse({
        message: "Staggered",
        accountIds: ["x-1", "bluesky-1"],
        postingMode: "schedule",
        accountSchedules: [
          { accountId: "bluesky-1", scheduledFor: "2099-01-05T12:00:00+02:00" },
          { accountId: "x-1", scheduledFor: "2099-01-05T08:30:00Z" },
        ],
      }),
      undefined,
      { bigBangEnabled: true },
    );

    expect(computeNextSlotTimes).not.toHaveBeenCalled();
    const saved = savePost.mock.calls[0][0];
    expect(saved.scheduledFor).toEqual(new Date("2099-01-05T08:30:00Z"));
    expect(saved.accountSchedules).toEqual([
      { accountId: "x-1", scheduledFor: new Date("2099-01-05T08:30:00Z") },
      { accountId: "bluesky-1", scheduledFor: new Date("2099-01-05T10:00:00Z") },
    ]);
    expect(result.post.accountSchedules).toHaveLength(2);
  });

  it("keeps planned per-account times on a draft", async () => {
    await createPost(
      "user-1",
      bigBangCreatePostSchema.parse({
        message: "Plan",
        accountIds: ["x-1", "bluesky-1"],
        postingMode: "draft",
        accountSchedules: [
          { accountId: "x-1", scheduledFor: "2099-01-05T08:30:00Z" },
          { accountId: "bluesky-1", scheduledFor: "2099-01-05T10:00:00Z" },
        ],
      }),
      undefined,
      { bigBangEnabled: true },
    );

    expect(savePost.mock.calls[0][0]).toMatchObject({ status: "draft", scheduledFor: null });
    expect(savePost.mock.calls[0][0].accountSchedules).toHaveLength(2);
  });

  it("rejects per-account times for an immediate post and unknown accounts", async () => {
    await expect(
      createPost(
        "user-1",
        bigBangCreatePostSchema.parse({
          message: "Now",
          accountIds: ["x-1", "bluesky-1"],
          postingMode: "now",
          accountSchedules: [{ accountId: "x-1", scheduledFor: "2099-01-05T08:30:00Z" }],
        }),
        undefined,
        { bigBangEnabled: true },
      ),
    ).rejects.toThrow("postingMode");
    await expect(
      createPost(
        "user-1",
        bigBangCreatePostSchema.parse({
          message: "Wrong account",
          accountIds: ["x-1"],
          postingMode: "schedule",
          accountSchedules: [{ accountId: "bluesky-1", scheduledFor: "2099-01-05T08:30:00Z" }],
        }),
        undefined,
        { bigBangEnabled: true },
      ),
    ).rejects.toThrow("accountSchedules");
    expect(savePost).not.toHaveBeenCalled();
  });

  it("refuses the advanced inputs for an account without the feature", async () => {
    jest.mocked(requireBigBangScheduling).mockRejectedValue(new ForbiddenError("Advanced scheduling is not enabled"));

    await expect(
      createPost(
        "user-1",
        bigBangCreatePostSchema.parse({ message: "Nope", accountIds: ["x-1"], postingMode: "next_slot" }),
      ),
    ).rejects.toThrow("not enabled");
    expect(savePost).not.toHaveBeenCalled();
  });

  it("leaves ordinary posts exactly as they were", async () => {
    const result = await createPost(
      "user-1",
      bigBangCreatePostSchema.parse({
        message: "Plain",
        accountIds: ["x-1"],
        postingMode: "schedule",
        scheduledFor: "2099-01-05T08:30:00Z",
      }),
    );

    expect(requireBigBangScheduling).not.toHaveBeenCalled();
    expect(Object.keys(savePost.mock.calls[0][0])).not.toEqual(
      expect.arrayContaining(["categoryId", "accountSchedules"]),
    );
    expect(result).not.toHaveProperty("nextSlot");
    expect(Object.keys(result.post)).not.toEqual(expect.arrayContaining(["category", "accountSchedules"]));
    expect(createPostOutputSchema.safeParse(result).success).toBe(true);
  });
});

describe("update_scheduled_post with advanced scheduling", () => {
  const scheduled = {
    id: "post-1",
    message: "Hello",
    status: "scheduled",
    accountIds: ["x-1", "bluesky-1"],
    accountOptions: undefined,
    media: [],
    thread: [],
    accountOverrides: {},
    createdAt: new Date(),
    updatedAt: new Date("2026-09-05T00:00:00Z"),
    scheduledFor: new Date("2099-02-01T09:00:00Z"),
  };

  beforeEach(() => {
    loadPost.mockResolvedValue(scheduled);
    updatePost.mockImplementation(async (_id: string, updates: Record<string, unknown>) => ({
      ...loadPost.mock.results[0].value,
      ...scheduled,
      ...updates,
    }));
  });

  it("moves a post to its next slots without creating another post", async () => {
    const result = await updateScheduledPost(
      "user-1",
      bigBangUpdateScheduledPostSchema.parse({ postId: "post-1", postingMode: "next_slot", categoryId: "cat-1" }),
      { bigBangEnabled: true },
    );

    expect(computeNextSlotTimes).toHaveBeenCalledWith(
      expect.objectContaining({ excludePostId: "post-1", categoryId: "cat-1", accountIds: ["x-1", "bluesky-1"] }),
    );
    expect(savePost).not.toHaveBeenCalled();
    const [id, updates] = updatePost.mock.calls[0];
    expect(id).toBe("post-1");
    expect(updates).toMatchObject({
      scheduledFor: FIRST,
      categoryId: "cat-1",
      accountSchedules: [
        { accountId: "x-1", scheduledFor: FIRST },
        { accountId: "bluesky-1", scheduledFor: SECOND },
      ],
    });
    expect(updates.status).toBeUndefined();
    expect(result.post.id).toBe("post-1");
    expect(result.post.accountSchedules).toEqual([
      { accountId: "x-1", platform: "x", scheduledFor: FIRST.toISOString() },
      { accountId: "bluesky-1", platform: "bluesky", scheduledFor: SECOND.toISOString() },
    ]);
    expect(result.summary).toMatchObject({
      scheduledForChanged: true,
      categoryChanged: true,
      accountSchedulesChanged: true,
    });
    expect(result.nextSlot?.platforms).toHaveLength(2);
    expect(bigBangUpdateScheduledPostOutputSchema.safeParse(result).error?.issues).toBeUndefined();
  });

  it("collapses a staggered post when a single scheduledFor is given", async () => {
    loadPost.mockResolvedValue({
      ...scheduled,
      scheduledFor: FIRST,
      accountSchedules: [
        { accountId: "x-1", scheduledFor: FIRST },
        { accountId: "bluesky-1", scheduledFor: SECOND },
      ],
    });

    await updateScheduledPost(
      "user-1",
      bigBangUpdateScheduledPostSchema.parse({ postId: "post-1", scheduledFor: "2099-03-01T08:00:00Z" }),
      { bigBangEnabled: true },
    );

    const [, updates] = updatePost.mock.calls[0];
    expect(updates.scheduledFor).toEqual(new Date("2099-03-01T08:00:00Z"));
    expect(updates.accountSchedules).toEqual([]);
  });

  it("moves the dispatcher pointer when only the account list of a staggered post changes", async () => {
    loadPost.mockResolvedValue({
      ...scheduled,
      scheduledFor: FIRST,
      accountSchedules: [
        { accountId: "x-1", scheduledFor: FIRST },
        { accountId: "bluesky-1", scheduledFor: SECOND },
      ],
    });

    await updateScheduledPost(
      "user-1",
      bigBangUpdateScheduledPostSchema.parse({ postId: "post-1", accountIds: ["bluesky-1"] }),
      { bigBangEnabled: true },
    );

    const [, updates] = updatePost.mock.calls[0];
    expect(updates.scheduledFor).toEqual(SECOND);
    expect(updates.accountSchedules).toEqual([]);
  });

  it("clears per-account times with an empty accountSchedules list", async () => {
    loadPost.mockResolvedValue({
      ...scheduled,
      scheduledFor: FIRST,
      accountSchedules: [
        { accountId: "x-1", scheduledFor: FIRST },
        { accountId: "bluesky-1", scheduledFor: SECOND },
      ],
    });

    await updateScheduledPost(
      "user-1",
      bigBangUpdateScheduledPostSchema.parse({ postId: "post-1", accountSchedules: [] }),
      {
        bigBangEnabled: true,
      },
    );

    const [, updates] = updatePost.mock.calls[0];
    expect(updates.accountSchedules).toEqual([]);
    expect(updates.scheduledFor).toEqual(FIRST);
  });

  it("removes the category with null", async () => {
    loadPost.mockResolvedValue({ ...scheduled, categoryId: "cat-1", category: CATEGORY });

    await updateScheduledPost(
      "user-1",
      bigBangUpdateScheduledPostSchema.parse({ postId: "post-1", categoryId: null }),
      {
        bigBangEnabled: true,
      },
    );

    expect(updatePost.mock.calls[0][1].categoryId).toBeNull();
  });

  it("refuses the advanced inputs for an account without the feature", async () => {
    jest.mocked(requireBigBangScheduling).mockRejectedValue(new ForbiddenError("Advanced scheduling is not enabled"));

    await expect(
      updateScheduledPost(
        "user-1",
        bigBangUpdateScheduledPostSchema.parse({ postId: "post-1", postingMode: "next_slot" }),
      ),
    ).rejects.toThrow("not enabled");
    expect(updatePost).not.toHaveBeenCalled();
  });
});

describe("inspect_posts with categories", () => {
  const post = {
    id: "post-1",
    message: "Hello",
    status: "scheduled",
    accountIds: ["x-1", "bluesky-1"],
    accountOptions: undefined,
    media: [],
    thread: [],
    accountOverrides: {},
    createdAt: new Date("2026-09-01T00:00:00Z"),
    updatedAt: new Date("2026-09-05T00:00:00Z"),
    scheduledFor: FIRST,
    categoryId: "cat-1",
    category: CATEGORY,
    accountSchedules: [
      { accountId: "x-1", scheduledFor: FIRST },
      { accountId: "bluesky-1", scheduledFor: SECOND },
    ],
  };

  it("filters by category and reports the category and per-account times", async () => {
    getScheduledPosts.mockResolvedValue({ data: [post], pagination: null });

    const result = await inspectPosts(
      "user-1",
      inspectPostsSchema.parse({ status: "scheduled", categoryId: "cat-1" }),
      { bigBangEnabled: true },
    );

    expect(getScheduledPosts).toHaveBeenCalledWith({ page: 1, limit: 10, category: "cat-1" });
    expect(result.posts[0]).toMatchObject({
      id: "post-1",
      categoryId: "cat-1",
      category: CATEGORY,
      accountSchedules: [
        { accountId: "x-1", platform: "x", scheduledFor: FIRST.toISOString() },
        { accountId: "bluesky-1", platform: "bluesky", scheduledFor: SECOND.toISOString() },
      ],
    });
    expect(bigBangInspectPostsOutputSchema.safeParse(result).error?.issues).toBeUndefined();
  });

  it('passes "none" through for uncategorized posts', async () => {
    getDraftPosts.mockResolvedValue({ data: [], pagination: null });

    await inspectPosts("user-1", inspectPostsSchema.parse({ status: "drafts", categoryId: "none" }), {
      bigBangEnabled: true,
    });

    expect(getDraftPosts).toHaveBeenCalledWith({ page: 1, limit: 10, category: "none" });
  });

  it("refuses the filter without the feature and omits the fields for everyone else", async () => {
    jest
      .mocked(requireBigBangScheduling)
      .mockRejectedValueOnce(new ForbiddenError("Advanced scheduling is not enabled"));
    await expect(
      inspectPosts("user-1", inspectPostsSchema.parse({ status: "scheduled", categoryId: "cat-1" })),
    ).rejects.toThrow("not enabled");

    getScheduledPosts.mockResolvedValue({ data: [post], pagination: null });
    const plain = await inspectPosts("user-1", inspectPostsSchema.parse({ status: "scheduled" }));
    expect(Object.keys(plain.posts[0])).not.toEqual(expect.arrayContaining(["category", "accountSchedules"]));
    expect(getScheduledPosts).toHaveBeenLastCalledWith({ page: 1, limit: 10, category: undefined });
  });
});
