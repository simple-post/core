import { NextRequest } from "next/server";

import { GET } from "@/app/api/v1/posts/[id]/route";
import { PostsModel } from "@/lib/db";
import { prisma } from "@/lib/prisma";

jest.mock("@/lib/middleware/auth", () => ({ requireReadAuth: async () => ({ user: { id: "owner" } }) }));
jest.mock("@/lib/db", () => ({ PostsModel: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ prisma: { publishCheckpoint: { findFirst: jest.fn() } } }));
jest.mock("@/lib/posting/update-post", () => ({}));
jest.mock("@/lib/quote/source", () => ({}));
jest.mock("@/lib/utils/media-cleanup", () => ({}));

const find = prisma.publishCheckpoint.findFirst as jest.Mock;
const getPostById = jest.fn();
const read = () =>
  GET(new NextRequest("https://example.test/api/v1/posts/current"), { params: Promise.resolve({ id: "current" }) });

beforeEach(() => {
  jest.resetAllMocks();
  (PostsModel as jest.Mock).mockImplementation(() => ({ getPostById }));
});

it.each([
  ["started", true],
  ["unknown", true],
  ["failed", false],
  ["succeeded", false],
] as const)("checks the live post operation in state %s independently of old receipts", async (state, blocked) => {
  const post = {
    id: "current",
    status: "failed",
    accountResults: { ig: { error: "PUBLISH_OUTCOME_UNKNOWN" } },
  };
  getPostById.mockResolvedValue(post);
  find.mockImplementation(({ where }) => (where.state.in.includes(state) ? { postId: post.id } : null));
  const result = await read();
  expect(PostsModel).toHaveBeenCalledWith("owner", { external: false });
  expect(getPostById).toHaveBeenCalledWith("current");
  expect(find).toHaveBeenCalledWith({
    where: { postId: "current", operation: "post", state: { in: ["started", "unknown"] } },
    select: { postId: true },
  });
  expect(await result.json()).toEqual({ post: { ...post, needsReconciliation: blocked } });
});

it("never looks up checkpoint data for a missing or inaccessible post", async () => {
  getPostById.mockResolvedValue(null);
  const result = await read();
  expect(result.status).toBe(404);
  expect(find).not.toHaveBeenCalled();
});

it("keeps the existing response and query cost for non-failed posts", async () => {
  const post = { id: "current", status: "draft" };
  getPostById.mockResolvedValue(post);
  const result = await read();
  expect(await result.json()).toEqual({ post });
  expect(find).not.toHaveBeenCalled();
});
