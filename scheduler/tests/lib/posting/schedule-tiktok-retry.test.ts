import { PostsModel } from "@/lib/db";
import { scheduleTikTokRetry } from "@/lib/posting/schedule-tiktok-retry";
import { prisma } from "@/lib/prisma";

jest.mock("@/lib/db", () => ({ PostsModel: jest.fn() }));
jest.mock("@/lib/prisma", () => ({
  prisma: { $transaction: jest.fn(), publishCheckpoint: { findMany: jest.fn() } },
}));
jest.mock("@/lib/oauth/credential-health", () => ({ getCredentialIssuesForPublishTime: jest.fn(async () => []) }));
jest.mock("@/lib/quote/source", () => ({ validateQuoteSource: jest.fn(async () => null) }));

const now = Date.now();
const inHours = (hours: number) => new Date(now + hours * 3_600_000);
const done = { platform: "x", success: true, completedAt: new Date(now - 60_000).toISOString() };
const paused = {
  accountId: "t1",
  platform: "tiktok",
  error: "TIKTOK_ACCOUNT_PAUSED",
  details: { pauseCode: "spam_risk_too_many_posts" },
};

let repository: { getPostById: jest.Mock; updatePost: jest.Mock };

beforeEach(() => {
  jest.clearAllMocks();
  repository = { getPostById: jest.fn(), updatePost: jest.fn(async (_id: string, data: unknown) => data) };
  jest.mocked(PostsModel).mockImplementation(() => repository as never);
  jest
    .mocked(prisma.$transaction)
    .mockImplementation((async (callback: (tx: unknown) => unknown) =>
      callback({ publishCheckpoint: prisma.publishCheckpoint })) as never);
  jest.mocked(prisma.publishCheckpoint.findMany).mockResolvedValue([]);
});

describe("scheduleTikTokRetry for staggered posts", () => {
  it("moves only the paused account, clears only its failure and leaves other accounts alone", async () => {
    repository.getPostById.mockResolvedValue({
      id: "p1",
      status: "scheduled",
      updatedAt: new Date(now - 1000),
      accountIds: ["x1", "t1", "b1"],
      accountResults: { x1: { accountId: "x1", ...done } },
      errorDetails: { failedPlatforms: [paused] },
      accountSchedules: [
        { accountId: "x1", scheduledFor: new Date(now - 7_200_000) },
        { accountId: "t1", scheduledFor: new Date(now - 3_600_000) },
        { accountId: "b1", scheduledFor: inHours(4) },
      ],
    });
    const retryAt = inHours(1);

    await scheduleTikTokRetry("u1", "p1", retryAt.toISOString());

    const data = repository.updatePost.mock.calls[0][1];
    expect(Object.keys(data.accountResults)).toEqual(["x1"]);
    expect(data.accountSchedules).toEqual([
      { accountId: "x1", scheduledFor: new Date(now - 7_200_000) },
      { accountId: "t1", scheduledFor: retryAt },
      { accountId: "b1", scheduledFor: inHours(4) },
    ]);
    // Pointer = earliest account still waiting.
    expect(data.scheduledFor).toEqual(retryAt);
  });

  it("keeps the pointer at a never-attempted account that is due before the retry", async () => {
    repository.getPostById.mockResolvedValue({
      id: "p1",
      status: "scheduled",
      updatedAt: new Date(now - 1000),
      accountIds: ["t1", "b1"],
      accountResults: null,
      errorDetails: { failedPlatforms: [paused] },
      accountSchedules: [
        { accountId: "t1", scheduledFor: new Date(now - 3_600_000) },
        { accountId: "b1", scheduledFor: inHours(1) },
      ],
    });

    await scheduleTikTokRetry("u1", "p1", inHours(3).toISOString());

    const data = repository.updatePost.mock.calls[0][1];
    expect(data.scheduledFor).toEqual(inHours(1));
    expect(data.accountSchedules).toEqual([
      { accountId: "t1", scheduledFor: inHours(3) },
      { accountId: "b1", scheduledFor: inHours(1) },
    ]);
  });
});
