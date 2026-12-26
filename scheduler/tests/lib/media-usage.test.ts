import { createHash } from "node:crypto";

import { mediaUsage } from "@/lib/media-library/usage";
import { prisma } from "@/lib/prisma";

jest.mock("@/lib/features", () => ({ hasFeature: async () => false }));
jest.mock("@/lib/prisma", () => ({ prisma: { mediaSource: { findMany: jest.fn() }, post: { findMany: jest.fn() } } }));
const media = [{ url: "first" }, { url: "second" }];
const base = {
  status: "published",
  message: "Hello",
  publishedAt: new Date(),
  scheduledFor: new Date(),
  accounts: [
    { id: "a", platform: "x" },
    { id: "b", platform: "threads" },
  ],
  media,
};
it("counts each effective post once including overrides, partial deliveries and thread segments", async () => {
  (prisma.mediaSource.findMany as jest.Mock).mockResolvedValue(
    media.map(({ url }) => ({ assetId: url, urlHash: createHash("sha256").update(url).digest("hex") })),
  );
  (prisma.post.findMany as jest.Mock).mockResolvedValue([
    { ...base, id: "one", thread: [{ media }] },
    {
      ...base,
      id: "two",
      status: "scheduled",
      accountOverrides: { a: { media: [] }, b: { media: [], thread: [{ media: [media[0]] }] } },
    },
    {
      ...base,
      id: "three",
      status: "failed",
      accountResults: { a: { accountId: "a", platform: "x", success: false } },
      media: [media[0]],
      thread: [{ media: [media[1]] }],
      threadResults: {
        a: [
          { index: 0, success: true },
          { index: 1, success: false },
        ],
      },
    },
    { ...base, id: "four", status: "failed" },
    { ...base, id: "five", status: "published", accountOverrides: { a: { media: [] }, b: { media: [] } } },
  ]);
  const { counts, history } = await mediaUsage("me");
  expect(counts).toEqual({ first: { published: 2, scheduled: 1 }, second: { published: 1, scheduled: 0 } });
  expect(history).toEqual([]);
  expect(prisma.post.findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: {
        userId: "me",
        workspaceReviewId: null,
        status: { in: ["draft", "scheduled", "pending", "published", "failed"] },
      },
    }),
  );
  (prisma.mediaSource.findMany as jest.Mock).mockResolvedValue([
    { assetId: "second", urlHash: createHash("sha256").update("second").digest("hex") },
  ]);
  const second = await mediaUsage("me", "second");
  expect(second.history).toMatchObject([{ id: "one", platforms: ["x", "threads"] }]);
  expect(prisma.mediaSource.findMany).toHaveBeenLastCalledWith(
    expect.objectContaining({
      where: { userId: "me", OR: [{ assetId: "second" }, { additionalAssetIds: { has: "second" } }] },
    }),
  );
});

it("attributes a rendered video once to every original image", async () => {
  (prisma.mediaSource.findMany as jest.Mock).mockResolvedValue([
    { assetId: "a", additionalAssetIds: ["b", "c"], urlHash: createHash("sha256").update("first").digest("hex") },
  ]);
  (prisma.post.findMany as jest.Mock).mockResolvedValue([{ ...base, id: "video" }]);
  const { counts } = await mediaUsage("me");
  expect(Object.keys(counts)).toEqual(["a", "b", "c"]);
  expect(counts.c.published).toBe(1);
});

it("shows only pending accounts at their own times on staggered posts and omits failed attempts", async () => {
  const later = new Date("2031-02-02T12:00:00Z");
  (prisma.mediaSource.findMany as jest.Mock).mockResolvedValue(
    media.map(({ url }) => ({ assetId: url, urlHash: createHash("sha256").update(url).digest("hex") })),
  );
  (prisma.post.findMany as jest.Mock).mockResolvedValue([
    {
      ...base,
      id: "staggered",
      status: "scheduled",
      scheduledFor: new Date("2031-01-01T10:00:00Z"),
      accountSchedules: [{ accountId: "b", scheduledFor: later }],
      accountResults: { a: { accountId: "a", platform: "x", success: false } },
      accountOverrides: { a: { media: [media[0]] }, b: { media: [media[1]] } },
    },
  ]);
  const { counts, history } = await mediaUsage("me");
  expect(counts).toEqual({ second: { published: 0, scheduled: 1 } });
  expect(history).toEqual([]);
  (prisma.mediaSource.findMany as jest.Mock).mockResolvedValue([
    { assetId: "second", urlHash: createHash("sha256").update("second").digest("hex") },
  ]);
  const second = await mediaUsage("me", "second");
  expect(second.history).toMatchObject([{ date: later.toISOString(), platforms: ["threads"] }]);
});

it("keeps a shared photo in both usage filters until the last account publishes", async () => {
  const completedAt = "2030-07-12T10:00:00.000Z";
  const scheduledFor = new Date("2030-07-13T10:00:00.000Z");
  (prisma.mediaSource.findMany as jest.Mock).mockResolvedValue([
    { assetId: "first", urlHash: createHash("sha256").update("first").digest("hex") },
  ]);
  (prisma.post.findMany as jest.Mock).mockResolvedValue([
    {
      ...base,
      id: "shared",
      status: "scheduled",
      scheduledFor,
      accountResults: { a: { accountId: "a", platform: "x", success: true, completedAt } },
    },
  ]);
  const { counts, history } = await mediaUsage("me", "first");
  expect(counts.first).toEqual({ published: 1, scheduled: 1 });
  expect(history).toMatchObject([
    { platforms: ["threads"], status: "scheduled", date: scheduledFor.toISOString() },
    { platforms: ["x"], status: "published", date: completedAt },
  ]);
});

it("reports saved drafts apart from published and scheduled use", async () => {
  (prisma.mediaSource.findMany as jest.Mock).mockResolvedValue(
    media.map(({ url }) => ({ assetId: url, urlHash: createHash("sha256").update(url).digest("hex") })),
  );
  (prisma.post.findMany as jest.Mock).mockResolvedValue([
    { ...base, id: "draft", status: "draft", accounts: [], media: [media[0]], thread: [{ media }] },
    { ...base, id: "sent", media: [media[1]] },
  ]);
  const { counts, drafts, history } = await mediaUsage("me");
  expect(counts).toEqual({ second: { published: 1, scheduled: 0 } });
  expect(drafts).toEqual({ first: 1, second: 1 });
  expect(history).toEqual([]);
});
