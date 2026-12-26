import { PostsModel } from "@/lib/db";
import { deleteScheduledSeries, scheduledSeries } from "@/lib/posting/post-series";
import { prisma } from "@/lib/prisma";
import { assertNoUnresolvedQuotes } from "@/lib/quote/source";

jest.mock("@/lib/prisma", () => ({ prisma: { post: { findMany: jest.fn() } } }));
jest.mock("@/lib/db", () => ({ PostsModel: jest.fn() }));
jest.mock("@/lib/quote/source", () => ({ assertNoUnresolvedQuotes: jest.fn() }));
jest.mock("@/lib/utils/media-cleanup", () => ({ deleteMediaFiles: jest.fn(), deleteAccountOptionFiles: jest.fn() }));

const row = (id: string, recycledFromId: string | null = null, repeatRule: unknown = null) => ({
  id,
  recycledFromId,
  repeatRule,
  scheduledFor: new Date("2030-01-01T09:00:00Z"),
});
const updatedAt = new Date("2029-12-01T00:00:00Z");
const getPostById = jest.fn();
const deletePost = jest.fn();

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(PostsModel).mockImplementation(() => ({ getPostById, deletePost }) as never);
  getPostById.mockImplementation(async (id: string) => ({ id, status: "scheduled", updatedAt, media: [] }));
  jest
    .mocked(prisma.post.findMany)
    .mockResolvedValue([
      row("root"),
      row("two", "root"),
      row("three", "root"),
      row("alone"),
      row("copy", "old"),
    ] as never);
});

it("groups repeats by their first post and ignores single posts", async () => {
  const series = await scheduledSeries("user");
  expect(series.map(({ posts, continues }) => [posts.map((post) => post.id), continues])).toEqual([
    [["root", "two", "three"], false],
  ]);
  expect(prisma.post.findMany).toHaveBeenCalledWith(
    expect.objectContaining({ where: expect.objectContaining({ userId: "user", status: "scheduled" }) }),
  );
});

it("counts one post that creates its next repeat as a series", async () => {
  jest.mocked(prisma.post.findMany).mockResolvedValue([row("root", null, { every: "week" })] as never);
  expect(await scheduledSeries("user")).toMatchObject([{ continues: true }]);
});

it("deletes the whole series and nothing else", async () => {
  await expect(deleteScheduledSeries("user", "two")).resolves.toBe(3);
  expect(deletePost.mock.calls).toEqual([
    ["three", updatedAt],
    ["two", updatedAt],
    ["root", updatedAt],
  ]);
});

it("leaves posts that were published meanwhile and other people's posts", async () => {
  getPostById.mockImplementation(async (id: string) => ({
    id,
    status: id === "root" ? "published" : "scheduled",
    updatedAt,
    media: [],
  }));
  await expect(deleteScheduledSeries("user", "root")).resolves.toBe(2);
  deletePost.mockClear();
  await expect(deleteScheduledSeries("user", "someone-elses")).resolves.toBe(0);
  expect(deletePost).not.toHaveBeenCalled();
});

it("deletes nothing when one repeat is refused", async () => {
  jest.mocked(assertNoUnresolvedQuotes).mockImplementation(async (_user, id) => {
    if (id === "three") throw new Error("quoted");
  });
  await expect(deleteScheduledSeries("user", "root")).rejects.toThrow("quoted");
  expect(deletePost).not.toHaveBeenCalled();
});
