import { NextRequest } from "next/server";

import { assertPostCategory } from "@/lib/categories/service";
import { PostsModel } from "@/lib/db";
import { hasFeature } from "@/lib/features";
import { requireAuth } from "@/lib/middleware/auth";
import { createPost } from "@/lib/posting/create-post";
import { computeNextSlotTimes } from "@/lib/posting-slots/next-slot";
import { prisma } from "@/lib/prisma";

jest.mock("@/lib/features", () => ({ hasFeature: jest.fn() }));
jest.mock("@/lib/prisma", () => ({
  prisma: { $transaction: jest.fn(), connectedAccount: { findMany: jest.fn() }, post: { findUnique: jest.fn() } },
}));
jest.mock("@/lib/middleware/auth", () => ({ requireAuth: jest.fn() }));
jest.mock("@/lib/analytics/events", () => ({
  measurementFailure: jest.fn(() => "rejected"),
  recordFunnelEvent: jest.fn(),
}));
jest.mock("@/lib/analytics/post-steps", () => ({
  postStepForMode: jest.fn(),
  recordPostStep: jest.fn(),
  sessionInterface: jest.fn(() => "api"),
}));
jest.mock("@/lib/youtube/api-access", () => ({
  assertSupportedAccounts: jest.fn(),
  assertSupportedPost: jest.fn(),
  isExternalRestSession: jest.fn(() => false),
}));
jest.mock("@/lib/db", () => ({ PostsModel: jest.fn() }));
jest.mock("@/lib/billing/subscriptions", () => ({
  assertCanCreatePost: jest.fn(),
  getBillingStatus: jest.fn(),
  lockUserForQuota: jest.fn(),
  toBillingSocialAccounts: jest.fn(() => []),
}));
jest.mock("@/lib/billing/schedule-warning", () => ({ getTrialExpiryScheduleWarning: jest.fn(() => null) }));
jest.mock("@/lib/media-ingestion", () => ({
  ingestPostMedia: jest.fn(async (_user: string, value: unknown) => value),
}));
jest.mock("@/lib/posting/schedule-credentials", () => ({ getCredentialIssuesForSchedule: jest.fn(async () => []) }));
jest.mock("@/lib/quote/source", () => ({ validateQuoteSource: jest.fn(async () => null) }));
jest.mock("@/lib/repost/settings", () => ({
  buildPublishedRepostState: jest.fn(),
  resolvePostRepostSettings: jest.fn(async () => ({ enabled: false, delayHours: 12 })),
}));
jest.mock("@/lib/validation/sdk-validation", () => ({
  validatePostForAccounts: jest.fn(async ({ accountIds }: { accountIds: string[] }) => ({
    accounts: accountIds.map((id) => ({ id, platform: "x" })),
    summary: { isValid: true, errors: [] },
  })),
}));
jest.mock("@/lib/validation/draft-image-fitting", () => ({ requiredDraftImageFittingErrors: jest.fn(async () => []) }));
jest.mock("@/lib/utils/storage-lifecycle", () => ({ queueStorageDeletion: jest.fn() }));
jest.mock("@/lib/preview/receipts", () => ({ linkPreviewPost: jest.fn() }));
jest.mock("@/lib/webhooks", () => ({ dispatchPostWebhooks: jest.fn() }));
jest.mock("@/lib/posting-slots/next-slot", () => ({ computeNextSlotTimes: jest.fn() }));
jest.mock("@/lib/categories/service", () => ({ assertPostCategory: jest.fn() }));

const now = Date.now();
const inHours = (hours: number) => new Date(now + hours * 3_600_000);

let repository: { createPost: jest.Mock; getPostById: jest.Mock };

const request = (body: Record<string, unknown>) =>
  new NextRequest("https://app.test/api/v1/posts", {
    method: "POST",
    body: JSON.stringify({ message: "hello", accountIds: ["a", "b"], ...body }),
    headers: { "content-type": "application/json" },
  });
const created = () => repository.createPost.mock.calls[0][0];

beforeEach(() => {
  jest.clearAllMocks();
  repository = {
    createPost: jest.fn(async (data: unknown) => ({ id: "p1", ...(data as object) })),
    getPostById: jest.fn(),
  };
  jest.mocked(PostsModel).mockImplementation(() => repository as never);
  jest.mocked(requireAuth).mockResolvedValue({ user: { id: "u1" } } as never);
  jest
    .mocked(prisma.$transaction)
    .mockImplementation((async (callback: (tx: unknown) => unknown) => callback({})) as never);
  jest.mocked(hasFeature).mockResolvedValue(false);
});

describe("post creation without BIGBANG", () => {
  it.each([
    ["categoryId", { categoryId: "c1" }],
    [
      "accountSchedules",
      { postingMode: "schedule", accountSchedules: [{ accountId: "a", scheduledFor: inHours(2).toISOString() }] },
    ],
    ["postingMode next_slot", { postingMode: "next_slot" }],
  ])("returns 403 for %s and creates nothing", async (_name, extra) => {
    const response = await createPost(request(extra));
    expect(response.status).toBe(403);
    expect(repository.createPost).not.toHaveBeenCalled();
  });

  it("schedules exactly as before: plain scheduledFor, no scheduling fields", async () => {
    const scheduledFor = inHours(3);
    const response = await createPost(request({ postingMode: "schedule", scheduledFor: scheduledFor.toISOString() }));
    expect(response.status).toBe(201);
    const data = created();
    expect(data.scheduledFor).toEqual(scheduledFor);
    expect(data).not.toHaveProperty("categoryId");
    expect(data).not.toHaveProperty("accountSchedules");
    expect(hasFeature).not.toHaveBeenCalled();
  });
});

describe("post creation with BIGBANG", () => {
  beforeEach(() => jest.mocked(hasFeature).mockResolvedValue(true));

  it("stores a category and staggered per-account times with the earliest as pointer", async () => {
    const early = inHours(2);
    const late = inHours(4);
    const response = await createPost(
      request({
        postingMode: "schedule",
        categoryId: "c1",
        // scheduledFor is ignored when accountSchedules are given.
        scheduledFor: inHours(10).toISOString(),
        accountSchedules: [
          { accountId: "a", scheduledFor: late.toISOString() },
          { accountId: "b", scheduledFor: early.toISOString() },
        ],
      }),
    );
    expect(response.status).toBe(201);
    expect(assertPostCategory).toHaveBeenCalledWith("u1", "c1", ["a", "b"]);
    expect(created()).toMatchObject({
      status: "scheduled",
      scheduledFor: early,
      categoryId: "c1",
      accountSchedules: [
        { accountId: "a", scheduledFor: late },
        { accountId: "b", scheduledFor: early },
      ],
    });
  });

  it("does not store rows when every account shares one time", async () => {
    const same = inHours(2).toISOString();
    await createPost(
      request({
        postingMode: "schedule",
        accountSchedules: [
          { accountId: "a", scheduledFor: same },
          { accountId: "b", scheduledFor: same },
        ],
      }),
    );
    expect(created().scheduledFor).toEqual(new Date(same));
    expect(created()).not.toHaveProperty("accountSchedules");
  });

  it("rejects past per-account times", async () => {
    const response = await createPost(
      request({
        postingMode: "schedule",
        accountSchedules: [{ accountId: "a", scheduledFor: new Date(now - 60_000).toISOString() }],
      }),
    );
    expect(response.status).toBe(400);
    expect(repository.createPost).not.toHaveBeenCalled();
  });

  it("rejects per-account times when publishing now", async () => {
    const response = await createPost(
      request({
        postingMode: "now",
        accountSchedules: [{ accountId: "a", scheduledFor: inHours(2).toISOString() }],
      }),
    );
    expect(response.status).toBe(400);
  });

  it("schedules into the next slots and stores staggered rows when platforms differ", async () => {
    jest.mocked(prisma.connectedAccount.findMany).mockResolvedValue([
      { id: "a", workspaceId: null },
      { id: "b", workspaceId: null },
    ] as never);
    const a = inHours(24);
    const b = inHours(26);
    jest.mocked(computeNextSlotTimes).mockResolvedValue([
      { accountId: "a", platform: "x", scheduledFor: a, source: "general" },
      { accountId: "b", platform: "bluesky", scheduledFor: b, source: "platform" },
    ]);
    const response = await createPost(request({ postingMode: "next_slot", timeZone: "Europe/Berlin" }));
    expect(response.status).toBe(201);
    expect(computeNextSlotTimes).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "u1", accountIds: ["a", "b"], timeZone: "Europe/Berlin" }),
    );
    expect(created()).toMatchObject({
      status: "scheduled",
      scheduledFor: a,
      accountSchedules: [
        { accountId: "a", scheduledFor: a },
        { accountId: "b", scheduledFor: b },
      ],
    });
  });

  it("uses a plain scheduledFor for next_slot when all platforms resolve to the same time", async () => {
    jest.mocked(prisma.connectedAccount.findMany).mockResolvedValue([
      { id: "a", workspaceId: null },
      { id: "b", workspaceId: null },
    ] as never);
    const same = inHours(24);
    jest.mocked(computeNextSlotTimes).mockResolvedValue([
      { accountId: "a", platform: "x", scheduledFor: same, source: "general" },
      { accountId: "b", platform: "bluesky", scheduledFor: same, source: "general" },
    ]);
    await createPost(request({ postingMode: "next_slot" }));
    expect(created().scheduledFor).toEqual(same);
    expect(created()).not.toHaveProperty("accountSchedules");
  });

  it("keeps planned per-account times on drafts without a pointer", async () => {
    await createPost(
      request({
        postingMode: "draft",
        accountSchedules: [
          { accountId: "a", scheduledFor: inHours(2).toISOString() },
          { accountId: "b", scheduledFor: inHours(3).toISOString() },
        ],
      }),
    );
    expect(created()).toMatchObject({ status: "draft", scheduledFor: null });
    expect(created().accountSchedules).toHaveLength(2);
  });
});
