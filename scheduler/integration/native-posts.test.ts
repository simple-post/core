import { listNativePosts, NativePostRequestRejectedError } from "@simple-post/sdk";

import { POST as telegram } from "@/app/api/webhooks/telegram/channel-posts/[accountId]/route";
import type { PlanKey } from "@/lib/billing/plans";
import { PostsModel } from "@/lib/db";
import { tagFor } from "@/lib/import-external";
import { inspectPosts } from "@/lib/mcp/tools/posts";
import { configureNativeTracking, importNativePosts, MONTH, runNativePostTracking } from "@/lib/native-posts/import";
import { getNativeScanPolicy } from "@/lib/native-posts/policy";
import * as credentialHealth from "@/lib/oauth/credential-health";
import { getOnboardingState, hasOnboardingPost } from "@/lib/onboarding/state";
import { refreshPostAnalytics } from "@/lib/post-analytics/service";
import * as accountLocks from "@/lib/posting/account-lock";
import { prisma } from "@/lib/prisma";
import { encryptConnectedAccountSecrets } from "@/lib/security/connected-account-secrets";

jest.mock("@simple-post/sdk", () => ({ ...jest.requireActual("@simple-post/sdk"), listNativePosts: jest.fn() }));
jest.mock("@/lib/post-analytics/access", () => ({
  ...jest.requireActual("@/lib/post-analytics/access"),
  canRefreshAnalytics: jest.fn().mockResolvedValue(true),
}));

const userId = "tracking-integration";
const HOUR = 60 * 60_000;
async function setPlan(planKey: PlanKey) {
  return prisma.complimentaryAccess.upsert({
    where: { userId },
    create: { userId, planKey, expiresAt: new Date(Date.now() + MONTH) },
    update: { planKey },
  });
}
async function advanceScanClocks(hours: number) {
  await prisma.nativeScanClock.updateMany({
    where: { userId },
    data: { attemptedAt: new Date(Date.now() - hours * HOUR) },
  });
}

async function account(id: string, platform: string, workspaceId: string | null = null) {
  await prisma.userFeature.createMany({ data: [{ userId, feature: tagFor(platform) }], skipDuplicates: true });
  return prisma.connectedAccount.create({
    data: {
      userId,
      id,
      platform,
      scope: ["x", "twitter"].includes(platform) ? "tweet.read users.read" : null,
      workspaceId,
      platformAccountId: platform === "telegram" ? "-100123" : id,
      ...encryptConnectedAccountSecrets({ accessToken: "fixture", refreshToken: null }),
    },
  });
}
function native(id: string) {
  return { id, body: "From provider", publishedAt: new Date(Date.now() - 3_600_000).toISOString() };
}
beforeEach(async () => {
  jest.clearAllMocks();
  jest.mocked(listNativePosts).mockReset();
  await prisma.nativeReadReservation.deleteMany({ where: { userId } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.user.create({ data: { id: userId, name: "Native posts", email: "native-posts@example.invalid" } });
  await setPlan("advanced");
});
afterAll(async () => {
  await prisma.nativeReadReservation.deleteMany({ where: { userId } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});
it("reserves at most one hundred reads across concurrent personal and workspace X connections, including ambiguous failures", async () => {
  const team = await prisma.teamWorkspace.create({
    data: { creatorId: userId, name: "Team", description: "", icon: "T" },
  });
  await account("tracking-x1", "x");
  await account("tracking-x2", "twitter", team.id);
  await Promise.all([
    configureNativeTracking(userId, null, "tracking-x1", true),
    configureNativeTracking(userId, team.id, "tracking-x2", true),
  ]);
  const read = jest.mocked(listNativePosts).mockRejectedValue(new Error("network timeout"));
  await Promise.allSettled([
    importNativePosts(userId, null, "tracking-x1"),
    importNativePosts(userId, team.id, "tracking-x2"),
  ]);
  expect(read).toHaveBeenCalledTimes(1);
  const limit = read.mock.calls[0][2];
  expect(limit).toBe(100);
  expect(await prisma.nativeReadReservation.aggregate({ where: { userId }, _sum: { quantity: true } })).toEqual({
    _sum: { quantity: 100 },
  });
  await prisma.nativeReadReservation.updateMany({
    where: { userId },
    data: { createdAt: new Date(Date.now() - MONTH - 1000) },
  });
  await prisma.nativePostImport.updateMany({ where: { accountId: "tracking-x1" }, data: { nextCheckAt: new Date(0) } });
  await advanceScanClocks(31 * 24);
  read.mockResolvedValue({ posts: [native("1")], fetched: 1 });
  await importNativePosts(userId, null, "tracking-x1");
  expect(await prisma.nativeReadReservation.aggregate({ where: { userId }, _sum: { quantity: true } })).toEqual({
    _sum: { quantity: 1 },
  });
});
it("recognizes root, thread, placement and imported IDs, resumes pages, and isolates team deliveries", async () => {
  const team = await prisma.teamWorkspace.create({
    data: { creatorId: userId, name: "Team", description: "", icon: "T" },
  });
  await prisma.userFeature.create({ data: { userId, feature: "TEAM_WORKSPACES" } });
  await prisma.teamMember.create({ data: { workspaceId: team.id, userId, role: "Admin", approver: true } });
  const acct = await account("tracking-team", "facebook", team.id);
  await prisma.post.create({
    data: {
      userId,
      accounts: { connect: { id: acct.id } },
      message: "published",
      status: "published",
      accountResults: { [acct.id]: { postId: "root", placementResults: [{ postId: "placement" }] } },
      threadResults: { [acct.id]: [{ postId: "thread" }] },
    },
  });
  await configureNativeTracking(userId, team.id, acct.id, true);
  const read = jest
    .mocked(listNativePosts)
    .mockResolvedValueOnce({
      posts: ["root", "placement", "thread", "native"].map((id) => native(id)),
      cursor: "second",
      fetched: 4,
    })
    .mockResolvedValueOnce({ posts: [native("native"), native("later")], fetched: 2 });
  expect(await importNativePosts(userId, team.id, acct.id)).toEqual({ imported: 1, hasMore: true });
  expect(await importNativePosts(userId, team.id, acct.id)).toEqual({ imported: 1, hasMore: false });
  expect(read.mock.calls[1][3]).toBe("second");
  const imported = await prisma.post.findMany({
    where: { importedNativeAccountId: acct.id },
    include: { accounts: true },
  });
  expect(imported).toHaveLength(2);
  expect(imported.every((post) => post.accounts[0].id === acct.id)).toBe(true);
  expect(await new PostsModel(userId).getPostById(imported[0].id)).toBeNull();
  const personal = await new PostsModel(userId).getPublishedPosts();
  expect(personal.data.some((post) => post.id === imported[0].id)).toBe(false);
  const input = { status: "posted" as const, nativeHistory: true, page: 1, limit: 10 };
  const fromTeam = await inspectPosts(userId, { ...input, workspaceId: team.id }, { teamWorkspacesEnabled: true });
  expect(fromTeam.posts.map((post) => post.id).sort()).toEqual(imported.map((post) => post.id).sort());
  await expect(inspectPosts(userId, input)).resolves.toMatchObject({ posts: [] });
  await expect(
    inspectPosts(userId, { ...input, workspaceId: team.id }, { teamWorkspacesEnabled: false }),
  ).rejects.toThrow("Workspace");
  await prisma.post.create({
    data: {
      userId,
      accounts: { connect: { id: acct.id } },
      message: "Late publish receipt",
      status: "published",
      accountResults: { [acct.id]: { postId: "native" } },
    },
  });
  expect(await prisma.post.count({ where: { importedNativeAccountId: acct.id } })).toBe(1);
  await prisma.connectedAccount.delete({ where: { id: acct.id } });
  expect(await prisma.post.count({ where: { importedNativeAccountId: { not: null }, userId } })).toBe(0);
});
it("accepts only new updates for the enabled Telegram channel, deduplicates retries and revokes its secret", async () => {
  const acct = await account("tracking-tg", "telegram");
  const setup = await configureNativeTracking(userId, null, acct.id, true);
  const secret = "secret" in setup ? setup.secret : "";
  async function send(token: string, chatId: number, date: number, messageId = 123) {
    return telegram(
      new Request("https://example.invalid", {
        method: "POST",
        headers: { "x-telegram-bot-api-secret-token": token },
        body: JSON.stringify({
          channel_post: { message_id: messageId, date, chat: { type: "channel", id: chatId }, text: "channel post" },
        }),
      }),
      { params: Promise.resolve({ accountId: acct.id }) },
    );
  }
  const now = Math.floor(Date.now() / 1000);
  await expect(send("wrong", -100_123, now)).resolves.toMatchObject({ status: 403 });
  await expect(send(secret!, -100_321, now)).resolves.toMatchObject({ status: 204 });
  await expect(send(secret!, -100_123, now - 3600)).resolves.toMatchObject({ status: 204 });
  expect(await prisma.post.count({ where: { userId } })).toBe(0);
  await Promise.all([send(secret!, -100_123, now), send(secret!, -100_123, now)]);
  expect(await prisma.post.count({ where: { userId } })).toBe(1);
  await expect(importNativePosts(userId, null, acct.id, "manual")).rejects.toMatchObject({ statusCode: 400 });
  await expect(prisma.nativePostImport.findUniqueOrThrow({ where: { accountId: acct.id } })).resolves.toMatchObject({
    lastError: null,
  });
  await setPlan("basic");
  await expect(send(secret!, -100_123, now, 124)).resolves.toMatchObject({ status: 204 });
  expect(await prisma.post.count({ where: { userId } })).toBe(1);
  await configureNativeTracking(userId, null, acct.id, false);
  await expect(send(secret!, -100_123, now)).resolves.toMatchObject({ status: 403 });
});

it("releases refused X requests, settles after mid-flight disable, and only uses already returned metrics", async () => {
  const acct = await account("tracking-x-auth", "twitter");
  await configureNativeTracking(userId, null, acct.id, true);
  const read = jest.mocked(listNativePosts);
  read.mockRejectedValueOnce(new NativePostRequestRejectedError(403));
  await expect(importNativePosts(userId, null, acct.id)).rejects.toThrow();
  expect(await prisma.nativeReadReservation.count({ where: { userId } })).toBe(0);
  await prisma.nativePostImport.updateMany({ where: { accountId: acct.id }, data: { nextCheckAt: new Date(0) } });
  await advanceScanClocks(25);
  read.mockImplementationOnce(async () => {
    await configureNativeTracking(userId, null, acct.id, false);
    return { fetched: 2, posts: [native("1"), native("2")] };
  });
  await expect(importNativePosts(userId, null, acct.id)).rejects.toThrow("Tracking changed");
  expect(await prisma.nativeReadReservation.aggregate({ where: { userId }, _sum: { quantity: true } })).toEqual({
    _sum: { quantity: 2 },
  });
  await configureNativeTracking(userId, null, acct.id, true);
  await advanceScanClocks(25);
  read.mockResolvedValueOnce({ fetched: 1, posts: [{ ...native("3"), metrics: { views: 5, likes: 1 } }] });
  await importNativePosts(userId, null, acct.id);
  const row = await prisma.postAnalytics.findFirstOrThrow({ where: { userId, accountId: acct.id } });
  expect(row).toMatchObject({ platform: "x", views: 5, likes: 1, status: "ok" });
  expect(await refreshPostAnalytics({ userId, postIds: [row.postId], rowIds: [row.id], force: true })).toMatchObject({
    refreshed: 0,
  });
  const personal = await inspectPosts(userId, { nativeHistory: true, status: "posted", page: 1, limit: 10 });
  expect(personal.posts.map((post) => post.id)).toEqual([row.postId]);
});

it("defers a second X account briefly while its sibling settles, preserving its continuation", async () => {
  await account("tracking-x-active", "x");
  await account("tracking-x-waiting", "x");
  await configureNativeTracking(userId, null, "tracking-x-active", true);
  await configureNativeTracking(userId, null, "tracking-x-waiting", true);
  let entered!: () => void;
  let resume!: () => void;
  const reading = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const release = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const reader = jest.mocked(listNativePosts);
  reader.mockImplementationOnce(async () => {
    entered();
    await release;
    return { posts: [], fetched: 2 };
  });
  const first = importNativePosts(userId, null, "tracking-x-active");
  await reading;
  try {
    expect(await importNativePosts(userId, null, "tracking-x-waiting")).toMatchObject({ hasMore: true });
    const waiting = await prisma.nativePostImport.findUniqueOrThrow({ where: { accountId: "tracking-x-waiting" } });
    expect(waiting.lastError).toBeNull();
    expect(waiting.nextCheckAt!.getTime() - Date.now()).toBeLessThan(121_000);
  } finally {
    resume();
    await first;
  }
  await prisma.nativePostImport.update({
    where: { accountId: "tracking-x-waiting" },
    data: { nextCheckAt: new Date(0) },
  });
  reader.mockResolvedValueOnce({ posts: [native("native-x")], fetched: 1 });
  await expect(importNativePosts(userId, null, "tracking-x-waiting")).resolves.toMatchObject({ imported: 1 });
  expect(reader.mock.calls.at(-1)?.[2]).toBe(98);
});

it("reconciles an imported TikTok video when analytics later resolves its publishing receipt", async () => {
  const acct = await account("tracking-tt", "tiktok");
  await prisma.connectedAccount.update({ where: { id: acct.id }, data: { scope: "video.list" } });
  const canonical = await prisma.post.create({
    data: {
      userId,
      message: "Video",
      status: "published",
      accounts: { connect: { id: acct.id } },
      accountResults: { [acct.id]: { postId: "publish-receipt" } },
    },
  });
  await configureNativeTracking(userId, null, acct.id, true);
  jest.mocked(listNativePosts).mockResolvedValueOnce({ posts: [native("public-video")], fetched: 1 });
  await importNativePosts(userId, null, acct.id);
  const seed = await prisma.postAnalytics.create({
    data: {
      postId: canonical.id,
      accountId: acct.id,
      userId,
      platform: "tiktok",
      publishedAt: new Date(),
      sourcePostId: "publish-receipt",
      platformPostId: "publish-receipt",
    },
  });
  expect(await prisma.post.count({ where: { importedNativeAccountId: acct.id } })).toBe(1);
  await prisma.postAnalytics.update({ where: { id: seed.id }, data: { platformPostId: "public-video" } });
  expect(await prisma.post.count({ where: { importedNativeAccountId: acct.id } })).toBe(0);
  expect(await prisma.post.count({ where: { userId } })).toBe(1);
});

it("keeps automatic X attempts through errors, reconnect aliases, empty pages and tracking toggles", async () => {
  const acct = await account("tracking-original", "twitter");
  await configureNativeTracking(userId, null, acct.id, true);
  const read = jest.mocked(listNativePosts).mockRejectedValueOnce(new NativePostRequestRejectedError(403));
  await expect(importNativePosts(userId, null, acct.id)).rejects.toThrow();
  await prisma.connectedAccount.delete({ where: { id: acct.id } });
  const alias = await account("tracking-reconnected", "x");
  await prisma.connectedAccount.update({
    where: { id: alias.id },
    data: { platformAccountId: acct.platformAccountId },
  });
  await configureNativeTracking(userId, null, alias.id, true);
  await importNativePosts(userId, null, alias.id);
  expect(read).toHaveBeenCalledTimes(1);
  const { nextCheckAt: automaticDue } = await prisma.nativePostImport.findUniqueOrThrow({
    where: { accountId: alias.id },
  });
  expect(automaticDue!.getTime()).toBeGreaterThan(Date.now() + 5.9 * HOUR);
  expect(automaticDue!.getTime()).toBeLessThanOrEqual(Date.now() + 6 * HOUR);
  read.mockResolvedValue({ posts: [], fetched: 0, cursor: "older" });
  await importNativePosts(userId, null, alias.id, "manual");
  await expect(prisma.nativePostImport.findUniqueOrThrow({ where: { accountId: alias.id } })).resolves.toMatchObject({
    nextCheckAt: automaticDue,
  });
  await configureNativeTracking(userId, null, alias.id, false);
  await configureNativeTracking(userId, null, alias.id, true);
  await expect(importNativePosts(userId, null, alias.id, "manual")).rejects.toMatchObject({ statusCode: 429 });
  await importNativePosts(userId, null, alias.id);
  expect(read).toHaveBeenCalledTimes(2);
  // A plan change reevaluates the durable attempt window even when the local due time resets.
  await setPlan("pro");
  await advanceScanClocks(7);
  await configureNativeTracking(userId, null, alias.id, false);
  await configureNativeTracking(userId, null, alias.id, true);
  await importNativePosts(userId, null, alias.id);
  expect(read).toHaveBeenCalledTimes(3);
  const paginatingX = await prisma.nativePostImport.findUniqueOrThrow({ where: { accountId: alias.id } });
  expect(paginatingX.cursor).toBe("older");
  await prisma.nativeScanClock.deleteMany({ where: { userId, key: "manual" } });
  await expect(importNativePosts(userId, null, alias.id, "manual")).rejects.toMatchObject({ statusCode: 409 });
  expect(await prisma.nativeScanClock.count({ where: { userId, key: "manual" } })).toBe(0);
  expect(paginatingX.nextCheckAt!.getTime()).toBeGreaterThan(Date.now() + 5.9 * HOUR);
  await prisma.nativePostImport.update({ where: { accountId: alias.id }, data: { nextCheckAt: new Date(0) } });
  await importNativePosts(userId, null, alias.id);
  expect(read).toHaveBeenCalledTimes(3);
  await advanceScanClocks(7);
  await prisma.nativePostImport.update({
    where: { accountId: alias.id },
    data: { nextCheckAt: new Date(0), since: new Date(Date.now() - MONTH - 2 * HOUR) },
  });
  const earliest = Date.now() - MONTH;
  read.mockResolvedValueOnce({ posts: [], fetched: 0 });
  await importNativePosts(userId, null, alias.id);
  const lastRequest = read.mock.calls.at(-1)!;
  expect(lastRequest[1].getTime()).toBeGreaterThanOrEqual(earliest);
  expect(lastRequest[3]).toBe("older");
});

it("reserves one manual sweep per owner across platforms and restores its automatic due time after pagination", async () => {
  const team = await prisma.teamWorkspace.create({
    data: { creatorId: userId, name: "Team", description: "", icon: "T" },
  });
  const first = await account("tracking-manual-fb", "facebook");
  const other = await account("tracking-manual-ig", "instagram", team.id);
  await configureNativeTracking(userId, null, first.id, true);
  await configureNativeTracking(userId, team.id, other.id, true);
  const read = jest.mocked(listNativePosts).mockResolvedValue({ posts: [], fetched: 0 });
  await Promise.all([importNativePosts(userId, null, first.id), importNativePosts(userId, team.id, other.id)]);
  const due = await prisma.nativePostImport.findMany({ where: { accountId: { in: [first.id, other.id] } } });
  read.mockResolvedValueOnce({ posts: [native("1")], fetched: 1, cursor: "p2" });
  const results = await Promise.allSettled([
    importNativePosts(userId, null, first.id, "manual"),
    importNativePosts(userId, team.id, other.id, "manual"),
  ]);
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  expect(results.find((result) => result.status === "rejected")).toMatchObject({ reason: { statusCode: 429 } });
  const winner = results[0].status === "fulfilled" ? first : other;
  const loser = results[0].status === "fulfilled" ? other : first;
  await expect(importNativePosts(userId, winner.workspaceId, winner.id, "manual")).rejects.toMatchObject({
    statusCode: 409,
  });
  await importNativePosts(userId, winner.workspaceId, winner.id);
  expect(read.mock.calls.at(-1)?.[3]).toBe("p2");
  for (const row of due) {
    await expect(
      prisma.nativePostImport.findUniqueOrThrow({ where: { accountId: row.accountId } }),
    ).resolves.toMatchObject({
      nextCheckAt: row.nextCheckAt,
    });
  }
  await expect(importNativePosts(userId, loser.workspaceId, loser.id, "manual")).rejects.toMatchObject({
    statusCode: 429,
  });
  expect(read).toHaveBeenCalledTimes(4);
});

it("does not count imported posts as the user's own publishing milestone", async () => {
  const acct = await account("tracking-milestone", "facebook");
  const publishedAt = new Date(Date.now() - 72 * HOUR);
  const base = { userId, message: "Post", status: "published", publishedAt, accounts: { connect: { id: acct.id } } };
  await prisma.post.create({ data: { ...base, importedNativeAccountId: acct.id, importedNativeId: "native-1" } });
  await expect(hasOnboardingPost(userId)).resolves.toBe(false);
  await expect(getOnboardingState(userId)).resolves.toMatchObject({ hasPublishedPost: false });
  await prisma.post.create({ data: base });
  await expect(hasOnboardingPost(userId)).resolves.toBe(true);
  await expect(getOnboardingState(userId)).resolves.toMatchObject({ hasPublishedPost: true });
});

it.each([
  ["starter", null],
  ["creator", 24],
  ["studio", 6],
  ["agency", 6],
] as const)("schedules automatic scans for the %s plan", async (planKey, automaticHours) => {
  await setPlan(planKey);
  await expect(getNativeScanPolicy(userId)).resolves.toMatchObject({ automaticHours });
});

it("applies subscription and LinkedIn gates before dispatch or provider reads, including previously enabled imports", async () => {
  const acct = await account("tracking-plan-fb", "facebook");
  await configureNativeTracking(userId, null, acct.id, true);
  await setPlan("basic");
  await expect(getNativeScanPolicy(userId)).resolves.toMatchObject({ automaticHours: null });
  await expect(configureNativeTracking(userId, null, acct.id, true)).rejects.toMatchObject({ statusCode: 403 });
  await expect(importNativePosts(userId, null, acct.id, "manual")).rejects.toMatchObject({ statusCode: 403 });
  await importNativePosts(userId, null, acct.id);
  await prisma.complimentaryAccess.delete({ where: { userId } });
  await prisma.freeTrial.create({ data: { userId, expiresAt: new Date(Date.now() + 24 * HOUR) } });
  await expect(getNativeScanPolicy(userId)).resolves.toMatchObject({ automaticHours: null });
  await expect(configureNativeTracking(userId, null, acct.id, true)).rejects.toMatchObject({ statusCode: 403 });
  await setPlan("pro");
  const linked = await account("tracking-plan-li", "linkedin");
  await prisma.connectedAccount.update({ where: { id: linked.id }, data: { scope: "r_member_social" } });
  const previous = process.env.NATIVE_POST_HISTORY_LINKEDIN_ENABLED;
  try {
    process.env.NATIVE_POST_HISTORY_LINKEDIN_ENABLED = "true";
    await configureNativeTracking(userId, null, linked.id, true);
    delete process.env.NATIVE_POST_HISTORY_LINKEDIN_ENABLED;
    await expect(configureNativeTracking(userId, null, linked.id, true)).rejects.toMatchObject({ statusCode: 403 });
    await expect(importNativePosts(userId, null, linked.id, "manual")).rejects.toMatchObject({ statusCode: 403 });
    await runNativePostTracking();
  } finally {
    if (previous === undefined) delete process.env.NATIVE_POST_HISTORY_LINKEDIN_ENABLED;
    else process.env.NATIVE_POST_HISTORY_LINKEDIN_ENABLED = previous;
  }
  expect(listNativePosts).not.toHaveBeenCalled();
  expect(await prisma.nativeScanClock.count({ where: { userId } })).toBe(0);
});

async function advanceStoredTime(hours: number) {
  await prisma.$executeRaw`UPDATE native_scan_clock SET "attemptedAt" = "attemptedAt" - (${hours} * interval '1 hour') WHERE "userId"=${userId}`;
  await prisma.$executeRaw`UPDATE native_post_import i SET "nextCheckAt" = i."nextCheckAt" - (${hours} * interval '1 hour'),
    "lastAutomaticAttemptAt" = i."lastAutomaticAttemptAt" - (${hours} * interval '1 hour')
    FROM connected_account a WHERE a.id = i."accountId" AND a."userId"=${userId}`;
}

it("adopts a plan upgrade on its next local six-hour check without toggling or refreshing credentials while cooling down", async () => {
  const acct = await account("tracking-upgrade", "facebook");
  await configureNativeTracking(userId, null, acct.id, true);
  const read = jest.mocked(listNativePosts).mockResolvedValue({ posts: [], fetched: 0 });
  const refresh = jest.spyOn(credentialHealth, "refreshConnectedAccountIfNeeded");
  try {
    await runNativePostTracking();
    await advanceStoredTime(6.01);
    await runNativePostTracking();
    expect(read).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    await setPlan("pro");
    await advanceStoredTime(6.01);
    await runNativePostTracking();
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    refresh.mockRestore();
  }
});

it("rotates the shared automatic slot across matching X identities and keeps the returned posts in their originating workspace", async () => {
  const team = await prisma.teamWorkspace.create({
    data: { creatorId: userId, name: "Team", description: "", icon: "T" },
  });
  const personal = await account("tracking-x-personal", "x");
  const shared = await account("tracking-x-team", "twitter", team.id);
  await prisma.connectedAccount.update({
    where: { id: shared.id },
    data: { platformAccountId: personal.platformAccountId },
  });
  await configureNativeTracking(userId, null, personal.id, true);
  await configureNativeTracking(userId, team.id, shared.id, true);
  const read = jest
    .mocked(listNativePosts)
    .mockImplementation(async (source) => ({ posts: [native("post-" + source.accountId)], fetched: 1 }));
  await runNativePostTracking();
  expect(read).toHaveBeenCalledTimes(1);
  await advanceStoredTime(24.01);
  await runNativePostTracking();
  expect(read).toHaveBeenCalledTimes(2);
  for (const acct of [personal, shared]) {
    const posts = await prisma.post.findMany({
      where: { importedNativeAccountId: acct.id },
      select: { importedNativeId: true },
    });
    expect(posts).toEqual([{ importedNativeId: "post-" + acct.id }]);
  }
});

it("keeps X reads unreserved during token refresh and skips the provider when tracking is stopped", async () => {
  const acct = await account("tracking-x-stopped", "x");
  await configureNativeTracking(userId, null, acct.id, true);
  const original = credentialHealth.refreshConnectedAccountIfNeeded;
  const refresh = jest
    .spyOn(credentialHealth, "refreshConnectedAccountIfNeeded")
    .mockImplementationOnce(async (...args) => {
      expect(await prisma.nativeReadReservation.count({ where: { userId } })).toBe(0);
      expect(await prisma.nativeScanClock.count({ where: { userId } })).toBe(0);
      await configureNativeTracking(userId, null, acct.id, false);
      return original(...args);
    });
  try {
    await expect(importNativePosts(userId, null, acct.id)).rejects.toMatchObject({ statusCode: 409 });
    expect(listNativePosts).not.toHaveBeenCalled();
    expect(await prisma.nativeReadReservation.count({ where: { userId } })).toBe(0);
  } finally {
    refresh.mockRestore();
  }
});

it("rechecks the plan and rolling cutoff after waiting for credentials", async () => {
  const acct = await account("tracking-x-downgrade", "x");
  await configureNativeTracking(userId, null, acct.id, true);
  const original = credentialHealth.refreshConnectedAccountIfNeeded;
  const refresh = jest
    .spyOn(credentialHealth, "refreshConnectedAccountIfNeeded")
    .mockImplementationOnce(async (...args) => {
      await setPlan("basic");
      return original(...args);
    });
  const read = jest.mocked(listNativePosts).mockResolvedValue({ posts: [], fetched: 0 });
  try {
    await expect(importNativePosts(userId, null, acct.id, "manual")).rejects.toMatchObject({ statusCode: 403 });
    expect(read).not.toHaveBeenCalled();
    expect(await prisma.nativeReadReservation.count({ where: { userId } })).toBe(0);
    expect(await prisma.nativeScanClock.count({ where: { userId } })).toBe(0);
    await setPlan("advanced");
    let readyAt = 0;
    refresh.mockImplementationOnce(async (...args) => {
      const result = await original(...args);
      await new Promise((resolve) => setTimeout(resolve, 10));
      readyAt = Date.now();
      return result;
    });
    await importNativePosts(userId, null, acct.id, "manual");
    expect(read.mock.calls[0][1].getTime()).toBeGreaterThanOrEqual(readyAt - MONTH);
  } finally {
    refresh.mockRestore();
  }
});

it("only lets the worker holding the reclaimed lease pay for an X request", async () => {
  const acct = await account("tracking-x-reclaimed", "x");
  await configureNativeTracking(userId, null, acct.id, true);
  let entered!: () => void, resume!: () => void, queued!: () => void;
  const waiting = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const release = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const reclaimed = new Promise<void>((resolve) => {
    queued = resolve;
  });
  const originalRefresh = credentialHealth.refreshConnectedAccountIfNeeded;
  const originalLock = accountLocks.withAccountLock;
  const refresh = jest
    .spyOn(credentialHealth, "refreshConnectedAccountIfNeeded")
    .mockImplementationOnce(async (...args) => {
      entered();
      await release;
      return originalRefresh(...args);
    });
  const lock = jest.spyOn(accountLocks, "withAccountLock").mockImplementation(originalLock);
  try {
    const read = jest.mocked(listNativePosts).mockResolvedValue({ posts: [native("reclaimed")], fetched: 1 });
    const first = importNativePosts(userId, null, acct.id);
    await waiting;
    await prisma.nativePostImport.update({ where: { accountId: acct.id }, data: { leaseUntil: new Date(0) } });
    lock.mockImplementationOnce((id, work) => {
      queued();
      return originalLock(id, work);
    });
    const second = importNativePosts(userId, null, acct.id);
    await reclaimed;
    resume();
    await expect(first).rejects.toMatchObject({ statusCode: 409 });
    await expect(second).resolves.toMatchObject({ imported: 1 });
    expect(read).toHaveBeenCalledTimes(1);
    expect(await prisma.nativeReadReservation.count({ where: { userId } })).toBe(1);
  } finally {
    resume();
    lock.mockRestore();
    refresh.mockRestore();
  }
});
