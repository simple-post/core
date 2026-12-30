import { createHmac } from "node:crypto";

import { POST } from "@/app/api/webhooks/instagram/route";
import { prisma } from "@/lib/prisma";
import { encryptConnectedAccountSecrets } from "@/lib/security/connected-account-secrets";
import { eraseStory } from "@/lib/social/story-replies";

jest.mock("@/lib/oauth/config", () => ({ getPlatformOAuthConfig: (platform: string) => ({ clientSecret: platform }) }));
jest.mock("@/lib/feature-platforms", () => ({ hasPlatformFeature: async () => true }));
jest.mock("@/lib/engagement", () => ({ hasEngagement: async () => true }));
jest.mock("@/lib/social/instagram-mentions", () => ({
  receiveInstagramMentions: jest.fn(),
  receiveInstagramComments: jest.fn(),
}));

const userId = "story-reply-fixture";
const accountId = "story-recipient";
const postId = "original-story";
const graphId = "17800000000000001";
const native = "4000000000000000123";
const placement = {
  placement: "story",
  success: true,
  postId: graphId,
  postUrl: `https://www.instagram.com/stories/studio/${native}/`,
};
const reply = {
  sender: { id: "11" },
  recipient: { id: "22" },
  timestamp: Date.now(),
  message: { mid: "test-mid", text: "A question", reply_to: { story: { id: native } } },
};

async function send(entry: unknown, app = "facebook") {
  // Simulate Graph returning a number beyond JavaScript’s safe integer range.
  const raw = JSON.stringify({ object: "instagram", entry: [null, entry] }).replace('"' + native + '"', native);
  const signature = "sha256=" + createHmac("sha256", app).update(raw).digest("hex");
  const response = await POST(
    new Request("https://example.test/api/webhooks/instagram", {
      method: "POST",
      body: raw,
      headers: { "x-hub-signature-256": signature },
    }),
  );
  expect(response.status).toBe(200);
}
beforeEach(async () => {
  jest.spyOn(global, "fetch").mockImplementation(async () => Response.json({ username: "visitor", name: "Visitor" }));
  await prisma.instagramUnsend.deleteMany({});
  jest.replaceProperty(process, "env", {
    ...process.env,
    INSTAGRAM_STORY_REPLIES: "true",
    INSTAGRAM_WEBHOOK_VERIFY_TOKEN: "verify",
  });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.user.create({ data: { id: userId, name: "Story", email: "story-test@example.invalid" } });
  await prisma.connectedAccount.create({
    data: {
      id: accountId,
      userId,
      platform: "instagram",
      platformAccountId: "22",
      scope: "instagram_manage_messages",
      ...encryptConnectedAccountSecrets({
        accessToken: "fixture",
        tokenMetadata: { instagramLogin: "facebook", verifiedInstagramProfileIds: ["44"] },
      }),
    },
  });
  await prisma.post.create({
    data: {
      id: postId,
      userId,
      status: "published",
      message: "",
      publishedAt: new Date(),
      accounts: { connect: { id: accountId } },
      accountOptions: { [accountId]: { placement: "both" } },
      accountResults: {
        [accountId]: {
          success: true,
          postId: "77",
          placementResults: [{ placement: "post", postId: "77", success: true }, placement],
        },
      },
    },
  });
});
afterEach(async () => {
  jest.restoreAllMocks();
  await prisma.user.deleteMany({ where: { id: userId } });
});
afterAll(async () => {
  await prisma.$disconnect();
});

it("stores the exact native Story ID once across messaging and messages changes", async () => {
  await send({ changes: [{ field: "messages", value: reply }] });
  const items = await prisma.socialActivityItem.findMany({ where: { userId } });
  expect(items).toMatchObject([
    {
      accountId,
      postId,
      kind: "story_reply",
      nativePostId: native,
      body: "A question",
      author: { username: "visitor" },
      providerData: { recipient: "11" },
    },
  ]);
  await send({ messaging: [reply] });
  expect(await prisma.socialActivityItem.count({ where: { userId } })).toBe(1);
});

it("retains matching by Graph ID and verified recipient alias on legacy Story results", async () => {
  await prisma.post.update({
    where: { id: postId },
    data: {
      accountOptions: { [accountId]: { placement: "story" } },
      accountResults: { [accountId]: { success: true, postId: graphId } },
    },
  });
  await send({
    messaging: [
      { ...reply, recipient: { id: "44" }, message: { ...reply.message, reply_to: { story: { id: graphId } } } },
    ],
  });
  expect(await prisma.socialActivityItem.count({ where: { userId } })).toBe(1);
});

it("rejects a wrong app, another recipient, a feed ID, partial matches, unrelated URLs and failed placements", async () => {
  await send({ messaging: [reply] }, "instagram");
  await send({ messaging: [{ ...reply, recipient: { id: "33" } }] });
  await send({ changes: [{ field: "comments", value: reply }] });
  for (const id of ["77", native.slice(0, -1)])
    await send({ messaging: [{ ...reply, message: { ...reply.message, reply_to: { story: { id } } } }] });
  for (const invalid of [
    { ...placement, success: false },
    { ...placement, postUrl: "https://example.invalid/stories/studio/" + native + "/" },
  ]) {
    await prisma.post.update({
      where: { id: postId },
      data: { accountResults: { [accountId]: { placementResults: [invalid] } } },
    });
    await send({ messaging: [reply] });
  }
  expect(await prisma.socialActivityItem.count({ where: { userId } })).toBe(0);
});

const removed = { ...reply, message: { mid: reply.message.mid, is_deleted: true } };
it("forgets the exact sender's message and reply, and ignores replays", async () => {
  await send({ messaging: [reply] });
  const item = await prisma.socialActivityItem.findFirstOrThrow({ where: { userId } });
  await prisma.socialActivityReply.create({
    data: { accountId, userId, activityItemId: item.id, idempotencyKey: "test", body: "answer", status: "sent" },
  });
  await send({ messaging: [removed] }, "instagram");
  await send({ messaging: [{ ...removed, sender: { id: "99" } }] });
  expect(await prisma.socialActivityItem.findUnique({ where: { id: item.id } })).toMatchObject({ body: "A question" });
  await send({ changes: [{ field: "messages", value: removed }] });
  await send({ messaging: [reply] });
  expect(
    await prisma.socialActivityItem.findUnique({ where: { id: item.id }, include: { replies: true } }),
  ).toMatchObject({ body: "", author: null, providerData: null, moderation: "deleted", canReply: false, replies: [] });
});
it("handles an unsend arriving before the original, scoped by sender, recipient and app", async () => {
  await send({ messaging: [removed, reply] });
  expect(await prisma.socialActivityItem.count({ where: { userId } })).toBe(0);
  expect(fetch).not.toHaveBeenCalled();
  await send({ messaging: [{ ...reply, sender: { id: "66" } }] });
  expect(await prisma.socialActivityItem.count({ where: { userId } })).toBe(1);
});
it("accepts direct login changes with inaccessible profiles", async () => {
  await prisma.connectedAccount.update({
    where: { id: accountId },
    data: { scope: "instagram_business_manage_messages", tokenMetadata: {} },
  });
  jest.mocked(fetch).mockRejectedValueOnce(new Error("unavailable"));
  await send({ messaging: [reply] }, "instagram");
  expect(await prisma.socialActivityItem.findFirst({ where: { userId } })).toMatchObject({
    body: "A question",
    author: null,
  });
  expect(fetch).toHaveBeenCalledWith(expect.stringContaining("graph.instagram.com/v25.0/11?"), expect.anything());
});

it("deletes only the selected account's local conversation, never the Instagram chat", async () => {
  await send({ messaging: [reply] });
  const item = await prisma.socialActivityItem.findFirstOrThrow({ where: { userId } });
  await expect(prisma.$transaction((tx) => eraseStory(tx, userId, "different", item.id))).rejects.toThrow();
  await prisma.$transaction((tx) => eraseStory(tx, userId, accountId, item.id));
  await send({ messaging: [reply] });
  expect(await prisma.socialActivityItem.findUnique({ where: { id: item.id } })).toMatchObject({
    body: "",
    author: null,
    moderation: "deleted",
  });
  expect(fetch).toHaveBeenCalledTimes(1);
});
