import { assertPostCategory } from "@/lib/categories/service";
import { PostsModel } from "@/lib/db";
import { hasFeature } from "@/lib/features";
import { executePostUpdate } from "@/lib/posting/update-post";
import { computeNextSlotTimes } from "@/lib/posting-slots/next-slot";
import { prisma } from "@/lib/prisma";
import type { AccountResultsMap, SocialPost } from "@/types";

jest.mock("@/lib/features", () => ({ hasFeature: jest.fn() }));
jest.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: jest.fn(),
    connectedAccount: { findMany: jest.fn() },
    publishCheckpoint: { count: jest.fn() },
  },
}));
jest.mock("@/lib/db", () => ({ PostsModel: jest.fn() }));
jest.mock("@/lib/billing/subscriptions", () => ({
  assertCanCreatePost: jest.fn(),
  getBillingStatus: jest.fn(),
  lockUserForQuota: jest.fn(),
  toBillingSocialAccounts: jest.fn(() => []),
}));
jest.mock("@/lib/billing/schedule-warning", () => ({ getTrialExpiryScheduleWarning: jest.fn(() => null) }));
jest.mock("@/lib/billing/trial", () => ({ getChargedTrialAccounts: jest.fn(() => []) }));
jest.mock("@/lib/media-ingestion", () => ({
  ingestPostMedia: jest.fn(async (_user: string, value: unknown) => value),
}));
jest.mock("@/lib/posting/schedule-credentials", () => ({ getCredentialIssuesForSchedule: jest.fn(async () => []) }));
jest.mock("@/lib/posting/scheduled-preflight-failure", () => ({ isConfirmedUnattemptedScheduledPost: jest.fn() }));
jest.mock("@/lib/quote/source", () => ({ validateQuoteSource: jest.fn(async () => null) }));
jest.mock("@/lib/validation/sdk-validation", () => ({
  validatePostForAccounts: jest.fn(async ({ accountIds }: { accountIds: string[] }) => ({
    accounts: accountIds.map((id) => ({ id, platform: "x" })),
    summary: { isValid: true, errors: [] },
  })),
}));
jest.mock("@/lib/validation/draft-image-fitting", () => ({ requiredDraftImageFittingErrors: jest.fn(async () => []) }));
jest.mock("@/lib/utils/media-cleanup", () => ({
  deleteMediaFiles: jest.fn(),
  deleteStorageUrls: jest.fn(),
  getRemovedAccountOptionThumbnailUrls: jest.fn(() => []),
}));
jest.mock("@/lib/utils/storage-lifecycle", () => ({ queueStorageDeletion: jest.fn() }));
jest.mock("@/lib/webhooks", () => ({ dispatchPostWebhooks: jest.fn() }));
jest.mock("@/lib/posting-slots/next-slot", () => ({ computeNextSlotTimes: jest.fn() }));
jest.mock("@/lib/categories/service", () => ({ assertPostCategory: jest.fn() }));

const now = Date.now();
const inHours = (hours: number) => new Date(now + hours * 3_600_000);
const result = (accountId: string, success: boolean) => ({
  accountId,
  platform: "x",
  success,
  completedAt: new Date(now - 60_000).toISOString(),
});

let repository: { getPostById: jest.Mock; updatePost: jest.Mock };

function currentPost(overrides: Partial<SocialPost> = {}): SocialPost & { updatedAt: Date } {
  return {
    id: "p1",
    message: "hello",
    accountIds: ["a", "b"],
    media: [],
    status: "scheduled",
    scheduledFor: inHours(2),
    createdAt: new Date(now - 3_600_000),
    updatedAt: new Date(now - 1000),
    repostEnabled: false,
    repostDelayHours: 12,
    accountSchedules: [],
    ...overrides,
  } as SocialPost & { updatedAt: Date };
}

const body = (extra: Record<string, unknown> = {}) => ({ message: "hello", accountIds: ["a", "b"], ...extra });
const savedUpdate = () => repository.updatePost.mock.calls[0][1];

beforeEach(() => {
  jest.clearAllMocks();
  repository = { getPostById: jest.fn(), updatePost: jest.fn(async (_id: string, data: unknown) => data) };
  jest.mocked(PostsModel).mockImplementation(() => repository as never);
  jest
    .mocked(prisma.$transaction)
    .mockImplementation((async (callback: (tx: unknown) => unknown) => callback({})) as never);
  jest.mocked(prisma.publishCheckpoint.count).mockResolvedValue(1);
  jest.mocked(prisma.connectedAccount.findMany).mockResolvedValue([]);
  jest.mocked(hasFeature).mockResolvedValue(false);
});

it("clears the last reply and overrides in storage when scheduling an edited draft", async () => {
  repository.getPostById.mockResolvedValue(
    currentPost({
      status: "draft",
      thread: [{ message: "Remove this reply" }],
      accountOverrides: { a: { message: "Old version" } },
    }),
  );
  await executePostUpdate(
    "u1",
    "p1",
    body({ postingMode: "schedule", scheduledFor: inHours(2).toISOString(), thread: [], accountOverrides: {} }),
  );
  expect(savedUpdate()).toMatchObject({ status: "scheduled", thread: [], accountOverrides: {} });
});

describe("BIGBANG gating of post updates", () => {
  it.each([
    ["categoryId", { categoryId: "c1" }],
    ["accountSchedules", { accountSchedules: [{ accountId: "a", scheduledFor: inHours(3).toISOString() }] }],
    ["postingMode next_slot", { postingMode: "next_slot" }],
  ])("returns 403 for users without BIGBANG sending %s", async (_name, extra) => {
    repository.getPostById.mockResolvedValue(currentPost());
    await expect(executePostUpdate("u1", "p1", body(extra))).rejects.toMatchObject({ statusCode: 403 });
    expect(repository.updatePost).not.toHaveBeenCalled();
  });

  it("leaves a plain update untouched: no scheduling fields are written", async () => {
    repository.getPostById.mockResolvedValue(currentPost());
    await executePostUpdate("u1", "p1", body());
    const data = savedUpdate();
    expect(data).not.toHaveProperty("categoryId");
    expect(data).not.toHaveProperty("accountSchedules");
    expect(data.scheduledFor).toEqual(currentPost().scheduledFor);
    expect(hasFeature).not.toHaveBeenCalled();
  });
});

describe("BIGBANG updates", () => {
  beforeEach(() => jest.mocked(hasFeature).mockResolvedValue(true));

  it("stores per-account times with the earliest as the dispatcher pointer", async () => {
    repository.getPostById.mockResolvedValue(currentPost());
    const early = inHours(3);
    const late = inHours(5);
    await executePostUpdate(
      "u1",
      "p1",
      body({
        categoryId: "c1",
        accountSchedules: [
          { accountId: "b", scheduledFor: late.toISOString() },
          { accountId: "a", scheduledFor: early.toISOString() },
        ],
      }),
    );
    expect(assertPostCategory).toHaveBeenCalledWith("u1", "c1", ["a", "b"]);
    const data = savedUpdate();
    expect(data.scheduledFor).toEqual(early);
    expect(data.categoryId).toBe("c1");
    expect(data.accountSchedules).toEqual([
      { accountId: "a", scheduledFor: early },
      { accountId: "b", scheduledFor: late },
    ]);
  });

  it("collapses equal per-account times into a plain scheduledFor and clears old rows", async () => {
    repository.getPostById.mockResolvedValue(
      currentPost({
        accountSchedules: [
          { accountId: "a", scheduledFor: inHours(2) },
          { accountId: "b", scheduledFor: inHours(4) },
        ],
      }),
    );
    const same = inHours(6);
    await executePostUpdate(
      "u1",
      "p1",
      body({
        accountSchedules: [
          { accountId: "a", scheduledFor: same.toISOString() },
          { accountId: "b", scheduledFor: same.toISOString() },
        ],
      }),
    );
    expect(savedUpdate().scheduledFor).toEqual(same);
    expect(savedUpdate().accountSchedules).toEqual([]);
  });

  it("resolves next_slot through the slot service, excluding the post itself", async () => {
    repository.getPostById.mockResolvedValue(currentPost());
    jest.mocked(prisma.connectedAccount.findMany).mockResolvedValue([
      { id: "a", workspaceId: null },
      { id: "b", workspaceId: null },
    ] as never);
    const a = inHours(24);
    const b = inHours(26);
    jest.mocked(computeNextSlotTimes).mockResolvedValue([
      { accountId: "a", platform: "x", scheduledFor: a, source: "general" },
      { accountId: "b", platform: "bluesky", scheduledFor: b, source: "account" },
    ]);
    await executePostUpdate("u1", "p1", body({ postingMode: "next_slot", timeZone: "Europe/Berlin" }));
    expect(computeNextSlotTimes).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "u1",
        accountIds: ["a", "b"],
        excludePostId: "p1",
        timeZone: "Europe/Berlin",
      }),
    );
    expect(savedUpdate()).toMatchObject({
      status: "scheduled",
      scheduledFor: a,
      accountSchedules: [
        { accountId: "a", scheduledFor: a },
        { accountId: "b", scheduledFor: b },
      ],
    });
  });

  it("retries a failed staggered post by clearing failure entries and keeping successes", async () => {
    const accountResults: AccountResultsMap = { a: result("a", true), b: result("b", false) };
    repository.getPostById.mockResolvedValue(
      currentPost({
        status: "failed",
        scheduledFor: new Date(now - 7_200_000),
        accountResults,
        accountSchedules: [
          { accountId: "a", scheduledFor: new Date(now - 7_200_000) },
          { accountId: "b", scheduledFor: new Date(now - 3_600_000) },
        ],
      }),
    );
    const retryAt = inHours(1);
    await executePostUpdate("u1", "p1", body({ postingMode: "schedule", scheduledFor: retryAt.toISOString() }));
    const data = savedUpdate();
    expect(Object.keys(data.accountResults)).toEqual(["a"]);
    expect(data.status).toBe("scheduled");
    // Only the failed (unattempted again) account moves to the retry time.
    expect(data.scheduledFor).toEqual(retryAt);
    expect(data.accountSchedules).toEqual([
      { accountId: "a", scheduledFor: new Date(now - 7_200_000) },
      { accountId: "b", scheduledFor: retryAt },
    ]);
  });

  it("retry resets only failed accounts; never-attempted accounts keep their own rows", async () => {
    repository.getPostById.mockResolvedValue(
      currentPost({
        status: "failed",
        accountIds: ["a", "b", "c", "d"],
        scheduledFor: new Date(now - 3_600_000),
        accountResults: { a: result("a", true), b: result("b", false) },
        accountSchedules: [
          { accountId: "a", scheduledFor: new Date(now - 7_200_000) },
          { accountId: "b", scheduledFor: new Date(now - 3_600_000) },
          { accountId: "c", scheduledFor: inHours(5) },
          // Never attempted and already overdue: it can only go out at the retry time.
          { accountId: "d", scheduledFor: new Date(now - 1_800_000) },
        ],
      }),
    );
    const retryAt = inHours(1);
    await executePostUpdate(
      "u1",
      "p1",
      body({ accountIds: ["a", "b", "c", "d"], postingMode: "schedule", scheduledFor: retryAt.toISOString() }),
    );
    const data = savedUpdate();
    expect(Object.keys(data.accountResults)).toEqual(["a"]);
    expect(data.scheduledFor).toEqual(retryAt);
    expect(data.accountSchedules).toEqual([
      { accountId: "a", scheduledFor: new Date(now - 7_200_000) },
      { accountId: "b", scheduledFor: retryAt },
      { accountId: "c", scheduledFor: inHours(5) },
      { accountId: "d", scheduledFor: retryAt },
    ]);
  });

  it("rejects retrying a staggered post whose failed account time is still in the past", async () => {
    repository.getPostById.mockResolvedValue(
      currentPost({
        status: "failed",
        scheduledFor: new Date(now - 3_600_000),
        accountResults: { a: result("a", true), b: result("b", false) },
        accountSchedules: [
          { accountId: "a", scheduledFor: new Date(now - 7_200_000) },
          { accountId: "b", scheduledFor: new Date(now - 3_600_000) },
        ],
      }),
    );
    await expect(executePostUpdate("u1", "p1", body({ postingMode: "schedule" }))).rejects.toMatchObject({
      statusCode: 400,
    });
  });

  it("keeps existing results of a staggered scheduled post and edits only open accounts", async () => {
    repository.getPostById.mockResolvedValue(
      currentPost({
        scheduledFor: inHours(2),
        accountResults: { a: result("a", true) },
        accountSchedules: [
          { accountId: "a", scheduledFor: new Date(now - 60_000) },
          { accountId: "b", scheduledFor: inHours(2) },
        ],
      }),
    );
    await executePostUpdate("u1", "p1", body({ message: "edited" }));
    const data = savedUpdate();
    expect(Object.keys(data.accountResults)).toEqual(["a"]);
    expect(data.scheduledFor).toEqual(inHours(2));
  });

  it("keeps successful receipts on the next edit after rescheduling a withdrawn post at one time", async () => {
    const accountResults = { a: result("a", true) };
    repository.getPostById.mockResolvedValue(
      currentPost({ scheduledFor: inHours(2), accountSchedules: [], accountResults }),
    );
    await executePostUpdate(
      "u1",
      "p1",
      body({ message: "edited", postingMode: "schedule", scheduledFor: inHours(3).toISOString() }),
    );
    expect(savedUpdate().accountResults).toEqual(accountResults);
  });

  it("makes the post non-staggered again when publishing now", async () => {
    repository.getPostById.mockResolvedValue(
      currentPost({
        accountSchedules: [
          { accountId: "a", scheduledFor: inHours(2) },
          { accountId: "b", scheduledFor: inHours(4) },
        ],
      }),
    );
    jest.spyOn(console, "error").mockImplementation(() => {});
    await executePostUpdate("u1", "p1", body({ postingMode: "now" })).catch(() => undefined);
    expect(savedUpdate().accountSchedules).toEqual([]);
  });
});
