import { PostsModel } from "@/lib/db";
import { hasFeature } from "@/lib/features";
import { executeImmediateFirstComment } from "@/lib/first-comment/dispatch";
import {
  createPost,
  createPostSchema,
  previewPost,
  previewPostSchema,
  updateScheduledPost,
  updateScheduledPostSchema,
} from "@/lib/mcp/tools/posts";
import { validatePost, validatePostSchema } from "@/lib/mcp/tools/validation";
import { getPostingSummary, postToAccounts } from "@/lib/posting";
import { prisma } from "@/lib/prisma";
import { validatePostForAccounts } from "@/lib/validation/sdk-validation";

jest.mock("@/lib/features", () => ({ hasFeature: jest.fn().mockResolvedValue(true) }));
jest.mock("@/lib/db", () => ({ PostsModel: jest.fn() }));
jest.mock("@/lib/first-comment/dispatch", () => ({
  executeImmediateFirstComment: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("@/lib/media-ingestion", () => ({
  ingestPostMedia: jest.fn(async (_userId, input) => input),
}));
jest.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: jest.fn(),
    connectedAccount: { findMany: jest.fn() },
    post: { update: jest.fn() },
  },
}));
jest.mock("@/lib/mcp/tools/accounts", () => ({
  ...jest.requireActual("@/lib/mcp/tools/accounts"),
  listAccounts: jest.fn().mockResolvedValue({ accounts: [] }),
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

const savePost = jest.fn();
const loadPost = jest.fn();
const updatePost = jest.fn();

const xAccount = {
  id: "x-1",
  platform: "x",
  username: "alice",
  displayName: "Alice",
  scope: "tweet.write",
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(hasFeature).mockResolvedValue(true);
  jest
    .mocked(PostsModel)
    .mockImplementation(() => ({ createPost: savePost, getPostById: loadPost, updatePost }) as never);
  jest
    .mocked(prisma.$transaction)
    .mockImplementation((async (callback: (tx: unknown) => Promise<unknown>) => callback(prisma)) as never);
  jest.mocked(prisma.connectedAccount.findMany).mockResolvedValue([xAccount] as never);
  jest.mocked(validatePostForAccounts).mockResolvedValue({
    platforms: ["x"],
    accounts: [xAccount],
    results: [
      { accountId: "x-1", platform: "x", isValid: true, errors: [], warnings: [], rules: {}, usesCommonContent: true },
    ],
    summary: { isValid: true, errors: [], warnings: [] },
  } as never);
  jest.mocked(postToAccounts).mockResolvedValue([
    {
      accountId: "x-1",
      platform: "x",
      success: true,
      postId: "tweet-1",
      postUrl: "https://x.com/alice/status/tweet-1",
    },
  ]);
  jest.mocked(getPostingSummary).mockReturnValue({ overallSuccess: true, successCount: 1, failureCount: 0 });
  savePost.mockResolvedValue({
    id: "post-1",
    message: "Launch post",
    accountIds: ["x-1"],
    status: "pending",
    firstCommentEnabled: true,
    firstCommentText: "Link: https://example.com",
    firstCommentDelayMinutes: 0,
    firstCommentDueAt: null,
    firstCommentStatus: "not_applicable",
    firstCommentedAt: null,
    firstCommentResults: null,
    firstCommentErrorMessage: null,
    repostEnabled: false,
    repostDelayHours: 12,
    repostDueAt: null,
    repostStatus: "not_applicable",
    quotePostId: null,
  });
});

describe("MCP first comment tools", () => {
  it("forwards firstComment through validate_post and preview_post", async () => {
    const firstComment = { enabled: true, text: "Read the full guide", delayMinutes: 15 };

    await validatePost(
      "user-1",
      validatePostSchema.parse({
        message: "Launch post",
        accountIds: ["x-1"],
        firstComment,
      }),
    );

    expect(validatePostForAccounts).toHaveBeenCalledWith(
      expect.objectContaining({
        firstComment,
      }),
    );

    const preview = await previewPost(
      "user-1",
      previewPostSchema.parse({
        message: "Launch post",
        accountIds: ["x-1"],
        firstComment,
      }),
    );

    expect(preview.firstComment).toEqual(firstComment);
  });

  it("executes immediate first comment after create_post with delayMinutes=0", async () => {
    loadPost.mockResolvedValue({
      id: "post-1",
      message: "Launch post",
      accountIds: ["x-1"],
      status: "published",
      publishedAt: new Date("2026-12-18T12:00:00Z"),
      firstCommentEnabled: true,
      firstCommentText: "Link: https://example.com",
      firstCommentDelayMinutes: 0,
      firstCommentDueAt: new Date("2026-12-18T12:00:00Z"),
      firstCommentStatus: "completed",
      firstCommentedAt: new Date("2026-12-18T12:00:02Z"),
      firstCommentResults: { "x-1": { accountId: "x-1", platform: "x", success: true, postId: "reply-1" } },
      firstCommentErrorMessage: null,
      repostEnabled: false,
      repostDelayHours: 12,
      repostDueAt: null,
      repostStatus: "not_applicable",
      quotePostId: null,
    });

    const result = await createPost(
      "user-1",
      createPostSchema.parse({
        message: "Launch post",
        accountIds: ["x-1"],
        postingMode: "now",
        firstComment: { enabled: true, text: "Link: https://example.com", delayMinutes: 0 },
      }),
    );

    expect(executeImmediateFirstComment).toHaveBeenCalledWith(
      expect.objectContaining({
        postId: "post-1",
        userId: "user-1",
        text: "Link: https://example.com",
      }),
    );
    expect(result.post.firstCommentStatus).toBe("completed");
  });

  it("schedules delayed first comment when delayMinutes > 0", async () => {
    loadPost.mockResolvedValue({
      id: "post-1",
      message: "Launch post",
      accountIds: ["x-1"],
      status: "published",
      publishedAt: new Date("2026-12-18T12:00:00Z"),
      firstCommentEnabled: true,
      firstCommentText: "Delayed link",
      firstCommentDelayMinutes: 30,
      firstCommentDueAt: new Date("2026-12-18T12:30:00Z"),
      firstCommentStatus: "scheduled",
      firstCommentedAt: null,
      firstCommentResults: null,
      firstCommentErrorMessage: null,
      repostEnabled: false,
      repostDelayHours: 12,
      repostDueAt: null,
      repostStatus: "not_applicable",
      quotePostId: null,
    });

    const result = await createPost(
      "user-1",
      createPostSchema.parse({
        message: "Launch post",
        accountIds: ["x-1"],
        postingMode: "now",
        firstComment: { enabled: true, text: "Delayed link", delayMinutes: 30 },
      }),
    );

    expect(executeImmediateFirstComment).not.toHaveBeenCalled();
    expect(updatePost).toHaveBeenCalledWith(
      "post-1",
      expect.objectContaining({
        status: "published",
        firstCommentStatus: "scheduled",
        firstCommentDueAt: expect.any(Date),
      }),
    );
    expect(result.post.firstCommentStatus).toBe("scheduled");
    expect(result.post.firstCommentDelayMinutes).toBe(30);
  });

  it("updates firstComment settings on a scheduled post", async () => {
    const existing = {
      id: "post-1",
      message: "Scheduled post",
      accountIds: ["x-1"],
      accountOptions: {},
      accountOverrides: null,
      media: [],
      thread: null,
      status: "scheduled",
      scheduledFor: new Date("2099-01-01T12:00:00Z"),
      createdAt: new Date("2026-12-18T11:00:00Z"),
      updatedAt: new Date("2026-12-18T12:00:00Z"),
      publishedAt: null,
      accounts: [xAccount],
      accountResults: null,
      errorMessage: null,
      firstCommentEnabled: false,
      firstCommentText: null,
      firstCommentDelayMinutes: 0,
      firstCommentDueAt: null,
      firstCommentStatus: "not_applicable",
      firstCommentedAt: null,
      firstCommentResults: null,
      firstCommentErrorMessage: null,
      repostEnabled: false,
      repostDelayHours: 12,
      repostDueAt: null,
      repostStatus: "not_applicable",
      quotePostId: null,
    };
    loadPost.mockResolvedValue(existing);
    updatePost.mockResolvedValue({
      ...existing,
      firstCommentEnabled: true,
      firstCommentText: "Updated comment",
      firstCommentDelayMinutes: 60,
    });

    const result = await updateScheduledPost(
      "user-1",
      updateScheduledPostSchema.parse({
        postId: "post-1",
        firstComment: { enabled: true, text: "Updated comment", delayMinutes: 60 },
      }),
    );

    expect(updatePost).toHaveBeenCalledWith(
      "post-1",
      expect.objectContaining({
        firstCommentEnabled: true,
        firstCommentText: "Updated comment",
        firstCommentDelayMinutes: 60,
      }),
      expect.any(Object),
      expect.anything(),
    );
    expect(result.post.firstCommentEnabled).toBe(true);
    expect(result.post.firstCommentDelayMinutes).toBe(60);
  });

  it("rejects firstComment on preview, create, and update when user lacks BIGBANG feature", async () => {
    jest.mocked(hasFeature).mockResolvedValue(false);

    await expect(
      previewPost(
        "user-1",
        previewPostSchema.parse({
          message: "Launch post",
          accountIds: ["x-1"],
          firstComment: { enabled: true, text: "Blocked", delayMinutes: 0 },
        }),
      ),
    ).rejects.toMatchObject({ statusCode: 403 });

    await expect(
      createPost(
        "user-1",
        createPostSchema.parse({
          message: "Launch post",
          accountIds: ["x-1"],
          postingMode: "now",
          firstComment: { enabled: true, text: "Blocked", delayMinutes: 0 },
        }),
      ),
    ).rejects.toMatchObject({ statusCode: 403 });

    await expect(
      updateScheduledPost(
        "user-1",
        updateScheduledPostSchema.parse({
          postId: "post-1",
          firstComment: { enabled: true, text: "Blocked", delayMinutes: 10 },
        }),
      ),
    ).rejects.toMatchObject({ statusCode: 403 });
  });
});
