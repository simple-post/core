import { Prisma } from "@prisma/client";

import { PostsModel } from "@/lib/db";
import { prisma } from "@/lib/prisma";
import { ConflictError } from "@/lib/utils/errors";

jest.mock("@/lib/features", () => ({ hasFeature: async () => true }));

jest.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: jest.fn(),
    userFeature: { findUnique: jest.fn() },
    post: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
  },
}));

const postMock = jest.mocked(prisma.post);
const snapshotTime = new Date("2026-09-01T10:00:00Z");

function row() {
  return {
    id: "p1",
    userId: "u1",
    message: "original",
    accounts: [],
    media: [],
    status: "scheduled",
    createdAt: snapshotTime,
    updatedAt: snapshotTime,
    scheduledFor: new Date("2026-09-01T11:00:00Z"),
    repostEnabled: false,
    repostDelayHours: 12,
    repostStatus: "not_applicable",
  };
}

function missingRow() {
  return new Prisma.PrismaClientKnownRequestError("Record no longer matches", {
    code: "P2025",
    clientVersion: "6.16.3",
  });
}

beforeEach(() => {
  jest.resetAllMocks();
  jest
    .mocked(prisma.$transaction)
    .mockImplementation((async (callback: (tx: unknown) => unknown) => callback({ ...prisma })) as never);
});

it("includes overdue scheduled posts in the queue and pagination count", async () => {
  const overdue = row();
  postMock.findMany.mockResolvedValue([overdue] as never);
  postMock.count.mockResolvedValue(1);
  const result = await new PostsModel("u1").getScheduledPosts();
  expect(result.data.map((post) => post.id)).toEqual(["p1"]);
  expect(result.pagination.total).toBe(1);
  expect(postMock.findMany).toHaveBeenCalledWith(
    expect.objectContaining({ where: { userId: "u1", workspaceReviewId: null, status: "scheduled" } }),
  );
  expect(postMock.count).toHaveBeenCalledWith({
    where: { userId: "u1", workspaceReviewId: null, status: "scheduled" },
  });
});

it.each([
  {
    method: "getScheduledPosts" as const,
    status: "scheduled",
    orderBy: [{ scheduledFor: { sort: "asc", nulls: "last" } }, { id: "asc" }],
  },
  {
    method: "getPastPosts" as const,
    status: "published",
    include: {
      media: true,
      accounts: true,
      category: expect.any(Object),
      accountSchedules: expect.any(Object),
      analytics: {
        where: { platform: { in: expect.not.arrayContaining(["youtube"]) } },
        select: expect.objectContaining({ views: true, likes: true }),
      },
    },
    orderBy: [
      { publishedAt: { sort: "desc", nulls: "last" } },
      { scheduledFor: { sort: "desc", nulls: "last" } },
      { createdAt: "desc" },
      { id: "desc" },
    ],
  },
  {
    method: "getFailedPosts" as const,
    status: "failed",
    orderBy: [{ scheduledFor: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }, { id: "desc" }],
  },
])("$method orders by the post timestamp before pagination", async ({ method, status, orderBy, include }) => {
  postMock.findMany.mockResolvedValue([]);
  postMock.count.mockResolvedValue(60);

  const result = await new PostsModel("u1")[method]({ page: 2, limit: 25 });

  const where = {
    userId: "u1",
    workspaceReviewId: null,
    status,
    ...(status === "published" && {
      OR: [{ importedNativeAccountId: null }, { importedNativeAccount: { workspaceId: null } }],
    }),
  };
  expect(postMock.findMany).toHaveBeenCalledWith({
    where,
    include: include ?? {
      media: true,
      accounts: true,
      category: expect.any(Object),
      accountSchedules: expect.any(Object),
    },
    orderBy,
    skip: 25,
    take: 25,
  });
  expect(postMock.count).toHaveBeenCalledWith({ where });
  expect(result.pagination).toEqual({
    page: 2,
    limit: 25,
    total: 60,
    totalPages: 3,
    hasNextPage: true,
    hasPreviousPage: true,
  });
});

it.each(["pending", "scheduled"])("rejects an edit when a %s row changed during validation", async (status) => {
  const original = row();
  postMock.findFirst.mockResolvedValue(original as never);
  const repository = new PostsModel("u1");
  const snapshot = (await repository.getPostById("p1"))!;
  const current = { ...original, status, updatedAt: new Date(snapshotTime.getTime() + 1000) };
  postMock.update.mockImplementation((async ({ where }: { where: Prisma.PostWhereUniqueInput }) => {
    if (where.status !== current.status || (where.updatedAt as Date)?.getTime() !== current.updatedAt.getTime()) {
      throw missingRow();
    }
    return current;
  }) as never);

  await expect(
    repository.updatePost(
      "p1",
      { message: "replacement", status: "scheduled" },
      {
        status: snapshot.status,
        updatedAt: snapshot.updatedAt,
      },
    ),
  ).rejects.toBeInstanceOf(ConflictError);
  expect(current.message).toBe("original");
});

it("preserves the missing-post error for an unversioned personal edit", async () => {
  const error = missingRow();
  postMock.update.mockRejectedValue(error);
  await expect(new PostsModel("u1").updatePost("missing", { message: "edit" })).rejects.toBe(error);
});

it("updates an unchanged snapshot with its ownership and version conditions", async () => {
  const original = row();
  postMock.update.mockResolvedValue({ ...original, message: "replacement" } as never);
  const result = await new PostsModel("u1").updatePost(
    "p1",
    { message: "replacement" },
    { status: "scheduled", updatedAt: snapshotTime },
  );
  expect(result.message).toBe("replacement");
  expect(postMock.update).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { id: "p1", userId: "u1", status: "scheduled", updatedAt: snapshotTime, workspaceReviewId: null },
    }),
  );
});

it("turns a conflicting delete into an actionable conflict and excludes active publishing", async () => {
  postMock.delete.mockRejectedValue(missingRow());
  await expect(new PostsModel("u1").deletePost("p1", snapshotTime)).rejects.toBeInstanceOf(ConflictError);
  expect(postMock.delete).toHaveBeenCalledWith({
    where: {
      id: "p1",
      userId: "u1",
      updatedAt: snapshotTime,
      status: { not: "pending" },
      repostStatus: { not: "pending" },
      firstCommentStatus: { not: "pending" },
    },
  });
});

jest.mock("@/lib/billing/subscriptions", () => ({ lockUserForQuota: jest.fn() }));
jest.mock("@/lib/utils/storage-lifecycle", () => ({
  assertStorageAvailable: jest.fn(),
  queueStorageDeletion: jest.fn(),
}));

describe("category filter and staggered posts", () => {
  it("filters list queries and counts by category id or uncategorized", async () => {
    postMock.findMany.mockResolvedValue([]);
    postMock.count.mockResolvedValue(0);
    postMock.aggregate = jest.fn().mockResolvedValue({ _max: { updatedAt: null } });

    await new PostsModel("u1").getScheduledPosts({ category: "c1" });
    expect(postMock.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { userId: "u1", workspaceReviewId: null, status: "scheduled", categoryId: "c1" },
      }),
    );
    await new PostsModel("u1").getDraftPosts({ category: "none" });
    expect(postMock.count).toHaveBeenLastCalledWith({
      where: { userId: "u1", workspaceReviewId: null, status: "draft", categoryId: null },
    });
    await new PostsModel("u1").getPostCounts({ category: "c1" });
    expect(postMock.count).toHaveBeenCalledWith({
      where: { userId: "u1", workspaceReviewId: null, status: "failed", categoryId: "c1" },
    });
  });

  it("does not filter by category when none is requested", async () => {
    postMock.findMany.mockResolvedValue([]);
    postMock.count.mockResolvedValue(0);
    await new PostsModel("u1").getFailedPosts();
    expect(postMock.count).toHaveBeenCalledWith({ where: { userId: "u1", workspaceReviewId: null, status: "failed" } });
  });

  it("returns staggered posts to the calendar when any per-account time is in range", async () => {
    postMock.findMany.mockResolvedValue([]);
    const start = new Date("2026-09-01T00:00:00Z");
    const end = new Date("2026-10-01T00:00:00Z");
    await new PostsModel("u1").getPostsBetween(start, end, { category: "c1" });
    expect(postMock.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: "u1",
          workspaceReviewId: null,
          status: { not: "draft" },
          AND: [{ OR: [{ importedNativeAccountId: null }, { importedNativeAccount: { workspaceId: null } }] }],
          categoryId: "c1",
          OR: [
            { scheduledFor: { gte: start, lt: end } },
            { publishedAt: { gte: start, lt: end } },
            { accountSchedules: { some: { scheduledFor: { gte: start, lt: end } } } },
          ],
        },
      }),
    );
  });

  it("maps category and per-account schedules, and omits them when absent", async () => {
    const plain = row();
    postMock.findFirst.mockResolvedValueOnce(plain as never);
    const unchanged = await new PostsModel("u1").getPostById("p1");
    expect(unchanged).not.toHaveProperty("categoryId");
    expect(unchanged).not.toHaveProperty("category");
    expect(unchanged).not.toHaveProperty("accountSchedules");

    const at = new Date("2026-09-02T09:00:00Z");
    postMock.findFirst.mockResolvedValueOnce({
      ...plain,
      categoryId: "c1",
      category: { id: "c1", name: "News", color: "blue" },
      accountSchedules: [{ accountId: "a1", scheduledFor: at }],
    } as never);
    const staggered = await new PostsModel("u1").getPostById("p1");
    expect(staggered).toMatchObject({
      categoryId: "c1",
      category: { id: "c1", name: "News", color: "blue" },
      accountSchedules: [{ accountId: "a1", scheduledFor: at }],
    });
  });

  it("updates quotes and categories together using Prisma relations", async () => {
    postMock.update.mockResolvedValue(row() as never);
    const repository = new PostsModel("u1");
    await repository.updatePost("p1", { status: "draft", quotePostId: null, categoryId: "c1" });
    const data = postMock.update.mock.calls[0][0].data;
    expect(data).toMatchObject({
      quotePost: { disconnect: true },
      category: { connect: { id: "c1" } },
    });
    expect(data).not.toHaveProperty("quotePostId");

    await repository.updatePost("p1", { quotePostId: "p2", categoryId: null });
    expect(postMock.update.mock.calls[1][0].data).toMatchObject({
      quotePost: { connect: { id: "p2" } },
      category: { disconnect: true },
    });
  });

  it("replaces per-account schedules and category on update, and leaves them alone otherwise", async () => {
    postMock.update.mockResolvedValue(row() as never);
    const at = new Date("2026-09-02T09:00:00Z");
    await new PostsModel("u1").updatePost("p1", {
      categoryId: "c1",
      accountSchedules: [{ accountId: "a1", scheduledFor: at }],
    });
    expect(postMock.update.mock.calls[0][0].data).toMatchObject({
      category: { connect: { id: "c1" } },
      accountSchedules: { deleteMany: {}, create: [{ accountId: "a1", scheduledFor: at }] },
    });

    await new PostsModel("u1").updatePost("p1", { categoryId: null, accountSchedules: [] });
    expect(postMock.update.mock.calls[1][0].data).toMatchObject({
      category: { disconnect: true },
      accountSchedules: { deleteMany: {} },
    });
    expect(postMock.update.mock.calls[1][0].data.accountSchedules).not.toHaveProperty("create");

    await new PostsModel("u1").updatePost("p1", { message: "x" });
    expect(postMock.update.mock.calls[2][0].data).not.toHaveProperty("quotePost");
    expect(postMock.update.mock.calls[2][0].data).not.toHaveProperty("category");
    expect(postMock.update.mock.calls[2][0].data).not.toHaveProperty("accountSchedules");
  });
});
