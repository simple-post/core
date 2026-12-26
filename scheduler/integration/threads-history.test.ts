import { disconnectAccount } from "@/lib/accounts/disconnect";
import { upsertConnectedAccount } from "@/lib/oauth/upsert";
import { prisma } from "@/lib/prisma";
import { cachedThreadsPost } from "@/lib/social/threads-cache";

const userId = "threads-reconnect-owner";
const identity = { userId, platform: "threads", platformAccountId: "501" };
const auth = {
  ...identity,
  accessToken: "new",
  refreshToken: null,
  expiresAt: null,
  scope: null,
  username: "renamed",
  displayName: null,
  email: null,
  profilePicture: null,
};
const old = "previous-threads";
const url = "https://www.threads.com/@author/post/Example";
const receipt = { accountId: old, platform: "threads", success: true, postId: "1822222222222222222", postUrl: url };
const other = { accountId: "elsewhere", platform: "facebook", success: true, postId: "333" };
const hosted = process.env.SELF_HOSTED;
beforeEach(async () => {
  process.env.SELF_HOSTED = "true";
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.user.create({ data: { id: userId, name: "History", email: "threads-history@example.invalid" } });
  await prisma.connectedAccount.create({ data: { ...identity, id: old, username: "author", accessToken: "old" } });
});
afterEach(async () => {
  await prisma.user.deleteMany({ where: { id: userId } });
  if (hosted === undefined) delete process.env.SELF_HOSTED;
  else process.env.SELF_HOSTED = hosted;
});
afterAll(async () => {
  await prisma.$disconnect();
});

async function publish(status = "published", firstCommentStatus = "not_applicable", success = true) {
  return prisma.post.create({
    data: {
      userId,
      status,
      firstCommentStatus,
      publishedAt: new Date(),
      message: "example",
      accounts: { connect: { id: old } },
      accountResults: { [old]: { ...receipt, success }, elsewhere: other },
      accountOverrides: { [old]: { message: "original" } },
      accountOptions: { [old]: { replyToId: "333" } },
      threadResults: { [old]: [{ index: 1, success: true, postId: "987" }] },
    },
  });
}
it("relinks only completed publications to a verified personal identity after disconnect, including repeated reconnects", async () => {
  const post = await publish();
  for (const status of ["scheduled", "draft", "pending", "failed"]) await publish(status);
  await publish("published", "scheduled");
  await publish("published", "not_applicable", false);
  await disconnectAccount(userId, null, old);
  expect(await prisma.detachedThreadsDelivery.count({ where: { accountId: old } })).toBe(1);
  // A different Threads account using the same handle cannot claim the history.
  await upsertConnectedAccount({ ...auth, platformAccountId: "502", username: "author" });
  expect(await prisma.postAnalytics.count({ where: { userId } })).toBe(0);
  expect(await prisma.post.count({ where: { userId, accounts: { some: {} } } })).toBe(0);
  for (let i = 0; i < 2; i++) {
    await upsertConnectedAccount(auth);
    const { id } = await prisma.connectedAccount.findFirstOrThrow({ where: identity });
    expect(id).not.toBe(old);
    expect(await prisma.post.count({ where: { userId, accounts: { some: { id } } } })).toBe(1);
    expect(await prisma.post.findUnique({ where: { id: post.id } })).toMatchObject({
      accountResults: { [id]: { ...receipt, accountId: id }, elsewhere: other },
      accountOverrides: { [id]: { message: "original" } },
      accountOptions: { [id]: { replyToId: "333" } },
      threadResults: { [id]: [{ index: 1, success: true, postId: "987" }] },
    });
    expect(await prisma.postAnalytics.findMany({ where: { userId } })).toEqual([
      expect.objectContaining({ postId: post.id, accountId: id, platformPostId: receipt.postId, status: "pending" }),
    ]);
    expect(await cachedThreadsPost(userId, null, id, { username: "author", code: "Example" })).toMatchObject({
      source: "history",
      postId: receipt.postId,
    });
    expect(await prisma.detachedThreadsDelivery.count({ where: { postId: post.id } })).toBe(0);
    await upsertConnectedAccount({ ...auth, reconnectAccountId: id });
    expect(await prisma.connectedAccount.findFirstOrThrow({ where: identity })).toMatchObject({ id });
    await disconnectAccount(userId, null, id);
  }
  await prisma.post.delete({ where: { id: post.id } });
  expect(await prisma.detachedThreadsDelivery.count({ where: { postId: post.id } })).toBe(0);
});

it("does not claim another owner's detached posts even for the same provider ID", async () => {
  const post = await publish();
  await disconnectAccount(userId, null, old);
  const second = await prisma.user.create({
    data: { id: "second-threads-history", name: "Other", email: "second-threads-history@example.invalid" },
  });
  try {
    await upsertConnectedAccount({ ...auth, userId: second.id });
    expect(await prisma.detachedThreadsDelivery.count({ where: { postId: post.id } })).toBe(1);
    expect(await prisma.post.count({ where: { id: post.id, accounts: { some: {} } } })).toBe(0);
  } finally {
    await prisma.user.delete({ where: { id: second.id } });
  }
});
