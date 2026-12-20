import { createPost } from "@/lib/mcp/tools/posts";
import { replyToPost, replyToPostSchema } from "@/lib/mcp/tools/reply";
import { prisma } from "@/lib/prisma";

jest.mock("@/lib/prisma", () => ({ prisma: { connectedAccount: { findFirst: jest.fn() } } }));
jest.mock("@/lib/mcp/tools/posts", () => ({ ...jest.requireActual("@/lib/mcp/tools/posts"), createPost: jest.fn() }));

const input = {
  accountId: "personal",
  parentPostId: "18446744073709551618",
  message: "Thanks!",
  idempotencyKey: "reply-1",
};

beforeEach(() => {
  jest.resetAllMocks();
  (prisma.connectedAccount.findFirst as jest.Mock).mockResolvedValue({ id: input.accountId });
});

it.each([
  undefined,
  null,
  "",
  " ",
  "0",
  "012",
  "1.5",
  "-1",
  "123 ",
  123,
  "AbC",
  "https://www.threads.com/@user/post/ABC",
  "1".repeat(41),
])("rejects invalid parent %p", (parentPostId) => {
  expect(replyToPostSchema.safeParse({ ...input, parentPostId }).success).toBe(false);
});

it("requires a retry key and disallows unrelated posting options", () => {
  expect(replyToPostSchema.safeParse({ ...input, idempotencyKey: " " }).success).toBe(false);
  expect(replyToPostSchema.safeParse({ ...input, postingMode: "schedule" }).success).toBe(false);
});

it("rejects accounts outside the user's personal Threads connections before posting", async () => {
  (prisma.connectedAccount.findFirst as jest.Mock).mockResolvedValue(null);
  await expect(replyToPost("owner", input)).rejects.toThrow("Threads account");
  expect(prisma.connectedAccount.findFirst).toHaveBeenCalledWith({
    where: { userId: "owner", workspaceId: null, id: "personal", platform: "threads" },
    select: { id: true },
  });
  expect(createPost).not.toHaveBeenCalled();
});

it("publishes once via createPost with the exact ID, no auto-repost, and preserves observed results", async () => {
  const result = {
    summary: { overallSuccess: true },
    postingResults: [{ success: true, parentPostId: "456", replyVerification: "mismatch" }],
  };
  (createPost as jest.Mock).mockResolvedValue(result);
  await expect(replyToPost("owner", replyToPostSchema.parse(input))).resolves.toEqual(result);
  expect(createPost).toHaveBeenCalledTimes(1);
  expect(createPost).toHaveBeenCalledWith(
    "owner",
    {
      accountIds: ["personal"],
      accountOptions: { personal: { replyToId: input.parentPostId } },
      postingMode: "now",
      message: input.message,
      idempotencyKey: input.idempotencyKey,
    },
    expect.objectContaining({ enabled: false }),
  );
});

it("does not describe an unrelated idempotent replay as this reply", async () => {
  (createPost as jest.Mock).mockResolvedValue({
    summary: { replayed: true },
    post: { accountIds: ["personal"], accountOptions: {} },
  });
  await expect(replyToPost("owner", input)).rejects.toThrow("different post");
  expect(createPost).toHaveBeenCalledTimes(1);
});
