import { NextRequest } from "next/server";

import { POST } from "@/app/api/social/meta/route";
import { prisma } from "@/lib/prisma";
import { changeComment, UnconfirmedCommentError } from "@/lib/social/meta-graph";
import { workspaceConnections } from "@/lib/workspaces/connections";

jest.mock("@/lib/social/story-replies", () => ({ subscribe: jest.fn(async () => true) }));
jest.mock("@/lib/middleware/auth", () => ({ requireBrowserSession: async () => ({ user: { id: "owner" } }) }));
jest.mock("@/lib/workspaces/connections", () => ({
  workspaceConnections: jest.fn(async () => ({ userId: "owner", workspaceId: "team" })),
}));
jest.mock("@/lib/billing/subscriptions", () => ({ assertActiveSubscription: jest.fn() }));
jest.mock("@/lib/feature-platforms", () => ({ hasPlatformFeature: async () => true }));
jest.mock("@/lib/engagement", () => ({ hasEngagement: async () => true }));
jest.mock("@/lib/social/meta-graph", () => ({
  ...jest.requireActual("@/lib/social/meta-graph"),
  changeComment: jest.fn(),
}));
jest.mock("@/lib/social/activity", () => ({
  refreshedAccount: async (_owner: string, id: string) => ({
    platform: id,
    platformAccountId: "123",
    accessToken: "fixture",
    scope: "instagram_business_manage_messages",
  }),
}));
jest.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: { findFirst: jest.fn() },
    post: { findFirst: jest.fn() },
    instagramReplyRule: { deleteMany: jest.fn(), createMany: jest.fn() },
    pageComment: { createMany: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
    socialActivityItem: { findFirst: jest.fn(), updateMany: jest.fn() },
  },
}));

const create = { action: "create", postId: "post", body: "Hello", key: "00000000-0000-4000-8000-000000000001" };
function send(data: Record<string, unknown>, accountId = "facebook", site = "same-origin") {
  return POST(
    new NextRequest("https://example.test/api/social/meta?workspace=team", {
      method: "POST",
      headers: { "Content-Type": "application/json", "sec-fetch-site": site },
      body: JSON.stringify({ accountId, ...data }),
    }),
  );
}
beforeEach(() => {
  jest.clearAllMocks();
  jest
    .mocked(prisma.connectedAccount.findFirst)
    .mockResolvedValue({ scope: "pages_manage_engagement instagram_business_manage_comments" } as never);
  jest
    .mocked(prisma.post.findFirst)
    .mockResolvedValue({ accountResults: { facebook: { postId: "123_456", success: true } } } as never);
  jest.mocked(prisma.pageComment.createMany).mockResolvedValue({ count: 1 });
  jest.mocked(changeComment).mockResolvedValue("123_789");
});
it("requires a same-site browser request and a valid comment", async () => {
  await expect(send(create, "facebook", "cross-site")).resolves.toHaveProperty("status", 403);
  await expect(send({ ...create, body: " " })).resolves.toHaveProperty("status", 400);
  expect(workspaceConnections).not.toHaveBeenCalled();
});
it("only acts on successful Page destinations owned by the selected workspace", async () => {
  await expect(send({ ...create, nativeId: "999" })).resolves.toHaveProperty("status", 200);
  expect(workspaceConnections).toHaveBeenCalledWith("owner", "team", true);
  expect(prisma.post.findFirst).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({ accounts: { some: { userId: "owner", workspaceId: "team", id: "facebook" } } }),
    }),
  );
  expect(changeComment).toHaveBeenCalledWith("facebook", "fixture", "123_456", "create", "Hello");
  expect(prisma.pageComment.update).toHaveBeenCalledWith(
    expect.objectContaining({ data: { status: "sent", nativeId: "123_789" } }),
  );
});
it("rejects inaccessible posts and missing grants before writes", async () => {
  jest.mocked(prisma.post.findFirst).mockResolvedValueOnce(null);
  await expect(send(create)).resolves.toHaveProperty("status", 404);
  jest.mocked(prisma.connectedAccount.findFirst).mockResolvedValueOnce({ scope: "pages_show_list" } as never);
  await expect(send(create)).resolves.toHaveProperty("status", 400);
  expect(changeComment).not.toHaveBeenCalled();
});
it("does not resend an uncertain or confirmed Page comment", async () => {
  jest.mocked(changeComment).mockRejectedValueOnce(new UnconfirmedCommentError());
  await expect(send(create)).resolves.toHaveProperty("status", 400);
  expect(prisma.pageComment.update).toHaveBeenCalledWith(expect.objectContaining({ data: { status: "uncertain" } }));
  jest.mocked(prisma.pageComment.createMany).mockResolvedValue({ count: 0 });
  jest
    .mocked(prisma.pageComment.findUnique)
    .mockResolvedValueOnce({ status: "uncertain" } as never)
    .mockResolvedValueOnce({ ...create, status: "sent" } as never);
  await expect(send(create)).resolves.toHaveProperty("status", 409);
  await expect(send(create)).resolves.toHaveProperty("status", 200);
  expect(changeComment).toHaveBeenCalledTimes(1);
});
it("only hides incoming comments attached to owned posts", async () => {
  jest
    .mocked(prisma.socialActivityItem.findFirst)
    .mockResolvedValueOnce({ id: "row", nativeId: "345" } as never)
    .mockResolvedValueOnce(null);
  const hide = { action: "hide", itemId: "row" };
  await expect(send(hide, "instagram")).resolves.toHaveProperty("status", 200);
  expect(changeComment).toHaveBeenCalledWith("instagram", "fixture", "345", "hide");
  expect(prisma.socialActivityItem.updateMany).toHaveBeenCalledWith(
    expect.objectContaining({ data: { moderation: "hidden" } }),
  );
  await expect(send(hide, "instagram")).resolves.toHaveProperty("status", 404);
  expect(changeComment).toHaveBeenCalledTimes(1);
});
it("requires a Facebook-linked Instagram account for public profile lookups", async () => {
  await expect(send({ action: "profile", username: "sample.studio" }, "instagram")).resolves.toHaveProperty(
    "status",
    400,
  );
});

it("binds automatic responses to the owned post, checks the direct grant and ignores supplied media IDs", async () => {
  const previous = process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN;
  process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN = "fixture";
  try {
    jest.mocked(prisma.socialActivityItem.findFirst).mockResolvedValue({
      postId: "post",
      nativePostId: "123",
      post: { accountResults: { instagram: { postId: "123", success: true } } },
    } as never);
    jest.mocked(prisma.instagramReplyRule.createMany).mockResolvedValue({ count: 1 });
    const payload = { action: "setRule", itemId: "row", mediaId: "999", keyword: "palette", body: "Blue" };
    const result = await send(payload, "instagram");
    expect(result.status).toBe(200);
    expect(prisma.instagramReplyRule.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ mediaId: "123", postId: "post", accountId: "instagram", keyword: "palette" })],
      skipDuplicates: true,
    });
    jest.mocked(prisma.connectedAccount.findFirst).mockResolvedValue({ scope: "instagram_manage_comments" } as never);
    const wrong = await send(payload, "instagram");
    expect(wrong.status).toBe(404);
    expect(prisma.instagramReplyRule.createMany).toHaveBeenCalledTimes(1);
  } finally {
    if (previous === undefined) delete process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN;
    else process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN = previous;
  }
});
