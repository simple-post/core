import { randomUUID } from "node:crypto";

import { library, seriesRpc } from "@/lib/media-library/service";
import { mediaUsage } from "@/lib/media-library/usage";
import { assets } from "@/lib/media-series/assets";
import { scheduleDays } from "@/lib/media-series/day-run";
import { dayAgent, saveDays, listDays, deleteDayDraft } from "@/lib/media-series/day-store";
import { selectionTool } from "@/lib/media-series/day-tools";
import { dayPlan, newPlan, togglePhoto, resize } from "@/lib/media-series/days";
import { startSchema } from "@/lib/media-series/plan";
import { control, runSeries, start } from "@/lib/media-series/runner";
import { summaries } from "@/lib/media-series/sources";
import { prisma } from "@/lib/prisma";
import { createWorkspace } from "@/lib/workspaces/access";
import { applyWorkspaceCommand } from "@/lib/workspaces/commands";

// Keep account, quota, content validation and transaction boundaries real.
// Substitute network inspection, provider credentials and the rendering service.
jest.mock("@simple-post/sdk", () => ({
  ...jest.requireActual("@simple-post/sdk"),
  uploadFromBuffer: async () => "https://media.example.invalid/approved.jpg",
  hydrateRemoteMediaSizesForAccounts: async () => [],
  validatePostReadiness: async () => [],
}));
jest.mock("@/lib/oauth/credential-health", () => ({
  refreshConnectedAccountIfNeeded: async (account: unknown) => ({ account }),
  getCredentialIssuesForPublishTime: async () => [],
}));
jest.mock("@/lib/security/connected-account-secrets", () => ({
  ...jest.requireActual("@/lib/security/connected-account-secrets"),
  decryptConnectedAccountSecrets: (account: unknown) => account,
}));
jest.mock("@/lib/media-library/service", () => ({
  library: jest.fn(),
  mediaScope: async (_: string, id?: string) => id ?? null,
  mediaAccess: jest.fn(),
  seriesRpc: jest.fn(),
}));
jest.mock("@/lib/media-series/assets", () => ({
  assets: jest.fn(),
  temporary: async (_: unknown, work: (bytes: Buffer) => Promise<unknown>) =>
    work(
      Buffer.from(
        "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082",
        "hex",
      ),
    ),
}));
jest.mock("@/lib/photo-video/access", () => ({ hasPhotoVideoAccess: async () => false }));
const userId = "media-series-test";
const actor = { id: userId, name: "Series test", email: "series@example.invalid", emailVerified: true };
async function clear() {
  await prisma.post.deleteMany({ where: { userId } });
  await prisma.user.deleteMany({ where: { id: userId } });
}
beforeEach(async () => {
  await clear();
  await prisma.user.create({ data: actor });
  await prisma.userFeature.create({ data: { userId, feature: "TEAM_WORKSPACES" } });
  await prisma.complimentaryAccess.create({ data: { userId, planKey: "advanced", expiresAt: new Date("2040-01-01") } });
  (library as jest.Mock).mockResolvedValue({
    items: ["a", "b", "c"].map((id) => ({ id, mimeType: "image/jpeg", status: "ready" })),
  });
  (assets as jest.Mock).mockResolvedValue([
    { id: "image", url: "https://media.example.invalid/series.jpg", type: "image", filename: "shoot.jpg", size: 67 },
  ]);
});
afterAll(async () => {
  await clear();
  await prisma.$disconnect();
});
async function input(team: boolean, repeat = false) {
  const space = team ? await createWorkspace(actor, { name: "Editorial", icon: "E", description: "" }) : null;
  const workspaceId = space?.id ?? null;
  const account = await prisma.connectedAccount.create({
    data: {
      userId,
      workspaceId,
      platform: "linkedin",
      platformAccountId: "test",
      accessToken: "fixture",
      displayName: "Brand",
    },
  });
  const row = {
    assetIds: ["a"],
    accountId: account.id,
    caption: "Test",
    at: new Date(Date.now() + 3_600_000).toISOString(),
    format: "photos",
    motion: "still",
    privacy: "private",
    crop: "original",
  };
  const rule = {
    ...row,
    days: 1,
    zone: "Europe/Berlin",
    albumId: "album",
    order: "ordered",
    size: 1,
    generate: false,
    brief: "",
  };
  return startSchema.parse({
    name: "Shoot",
    requestKey: randomUUID(),
    rows: [row],
    config: { workspaceId, action: team ? "review" : "draft", repeat: repeat ? rule : null },
  });
}
test("a team review is requested once and never approved or released by the worker", async () => {
  const plan = await input(true);
  const id = await start(userId, plan);
  expect(await start(userId, plan)).toBe(id);
  await Promise.all([runSeries(id), runSeries(id)]);
  const workspaceId = plan.config.workspaceId!;
  const series = await prisma.mediaSeries.findUniqueOrThrow({ where: { id }, include: { outputs: true } });
  expect(series).toMatchObject({ status: "done", error: null });
  expect(series.outputs).toHaveLength(1);
  const item = await prisma.teamPost.findFirstOrThrow({
    where: { workspaceId },
    include: { reviews: true, state: true },
  });
  expect(item).toMatchObject({
    deliveredAt: null,
    state: { kind: "review" },
    reviews: [{ outcome: null, requestedBy: userId }],
  });
  expect(await prisma.teamFile.count({ where: { workspaceId } })).toBe(1);
  expect(await prisma.post.count({ where: { userId } })).toBe(0);
  const decision = {
    action: "decide" as const,
    postId: item.id,
    reviewId: item.reviews[0].id,
    outcome: "approved" as const,
    body: "",
  };
  await prisma.teamMember.updateMany({ where: { workspaceId, userId }, data: { approver: false } });
  await expect(applyWorkspaceCommand(actor, workspaceId, decision)).rejects.toThrow();
  expect(await prisma.post.count({ where: { userId } })).toBe(0);
  await prisma.teamMember.updateMany({ where: { workspaceId, userId }, data: { approver: true } });
  await applyWorkspaceCommand(actor, workspaceId, decision);
  await applyWorkspaceCommand(actor, workspaceId, decision);
  expect(await prisma.post.findMany({ where: { userId } })).toMatchObject([
    { status: "scheduled", scheduledFor: new Date(plan.rows[0].at), workspaceReviewId: decision.reviewId },
  ]);
});
test("deleting the destination workspace removes pending rules without personal fallback", async () => {
  const plan = await input(true);
  const id = await start(userId, plan);
  await applyWorkspaceCommand(actor, plan.config.workspaceId!, { action: "deleteWorkspace", name: "Editorial" });
  await runSeries(id);
  expect(await prisma.mediaSeries.findUnique({ where: { id } })).toBeNull();
  expect(await prisma.post.count({ where: { userId } })).toBe(0);
});
test("team drafts stay editable and revoking the editor stops further creation", async () => {
  const plan = await input(true);
  plan.config.action = "draft";
  const workspaceId = plan.config.workspaceId!;
  await runSeries(await start(userId, plan));
  const item = await prisma.teamPost.findFirstOrThrow({
    where: { workspaceId },
    include: { reviews: true, state: true },
  });
  expect(item).toMatchObject({ state: { kind: "draft" }, reviews: [] });
  const id = await start(userId, { ...plan, requestKey: randomUUID() });
  await prisma.teamMember.updateMany({ where: { workspaceId, userId }, data: { role: "Viewer" } });
  await runSeries(id);
  expect(await prisma.teamPost.count({ where: { workspaceId } })).toBe(1);
  expect(await prisma.mediaSeries.findUnique({ where: { id } })).toMatchObject({ status: "failed" });
});
test("a pause wins over an in-flight batch and a resumed draft commits once", async () => {
  const plan = await input(false);
  const id = await start(userId, plan);
  await expect(control("other", id, "pause")).rejects.toThrow();
  (assets as jest.Mock).mockImplementationOnce(async () => {
    await control(userId, id, "pause");
    return null;
  });
  await runSeries(id);
  expect(await prisma.post.count({ where: { userId } })).toBe(0);
  await control(userId, id, "resume");
  await runSeries(id);
  expect(await prisma.mediaSeries.findUnique({ where: { id } })).toMatchObject({ status: "done", error: null });
  expect(await prisma.post.findMany({ where: { userId } })).toMatchObject([{ status: "draft" }]);
});
test("automatic batches wait on exhaustion and skip a duplicate when new uploads arrive", async () => {
  const plan = await input(false, true);
  const initial = { id: "a", key: "same" };
  (seriesRpc as jest.Mock).mockResolvedValue({ sections: [{ photos: [initial] }] });
  const id = await start(userId, plan);
  await expect(start(userId, { ...plan, requestKey: randomUUID() })).rejects.toThrow(/selection changed/i);
  await runSeries(id);
  await prisma.mediaSeries.update({
    where: { id },
    data: { lastSlot: new Date(Date.now() - 3_600_000), nextAt: new Date(0) },
  });
  await runSeries(id);
  expect(await prisma.mediaSeries.findUnique({ where: { id } })).toMatchObject({ status: "waiting" });
  (seriesRpc as jest.Mock).mockResolvedValue({
    sections: [{ photos: [initial, { id: "b", key: "same" }, { id: "c", key: "new" }] }],
  });
  await control(userId, id, "resume");
  await runSeries(id);
  const outputs = await prisma.mediaSeriesOutput.findMany({ where: { seriesId: id }, orderBy: { slot: "asc" } });
  expect(outputs.map((o) => o.assetIds)).toEqual([["a"], ["c"]]);
});
test("personal scheduling creates one scheduled post with its original source and future slot", async () => {
  const plan = await input(false);
  plan.config.action = "schedule";
  const id = await start(userId, plan);
  await runSeries(id);
  expect(await prisma.mediaSeries.findUnique({ where: { id } })).toMatchObject({ status: "done", error: null });
  expect(await prisma.post.findMany({ where: { userId } })).toMatchObject([
    { status: "scheduled", scheduledFor: new Date(plan.rows[0].at) },
  ]);
  expect(await mediaUsage(userId, "a")).toMatchObject({ counts: { a: { scheduled: 1 } } });
});
test("team usage follows the released file and disappears when membership ends", async () => {
  const plan = await input(true);
  const workspaceId = plan.config.workspaceId!;
  const seriesId = await start(userId, plan);
  await runSeries(seriesId);
  const output = await prisma.mediaSeriesOutput.findFirstOrThrow({ where: { seriesId } });
  const review = await prisma.teamReview.findFirstOrThrow({ where: { postId: output.postId } });
  const accountId = plan.rows[0].accountId;
  await prisma.teamReview.update({ where: { id: review.id }, data: { outcome: "approved", decidedBy: userId } });
  await prisma.post.create({
    data: {
      userId,
      workspaceReviewId: review.id,
      message: "Review",
      status: "scheduled",
      scheduledFor: output.slot,
      accounts: { connect: { id: accountId } },
      accountOverrides: {
        [accountId]: { media: [{ url: "https://media.example.invalid/released.jpg", id: output.fileIds[0] }] },
      },
    },
  });
  expect(await mediaUsage(userId, "a")).toMatchObject({
    counts: { a: { scheduled: 1 } },
    history: [{ id: output.postId, workspaceId }],
  });
  await prisma.teamMember.deleteMany({ where: { userId, workspaceId } });
  expect(await mediaUsage(userId, "a")).toMatchObject({ counts: {}, history: [] });
});

async function threeDays() {
  const plan = await input(false);
  plan.config.action = "schedule";
  const first = plan.rows[0];
  plan.rows = ["a", "b", "c"].map((id, i) => ({
    ...first,
    assetIds: [id],
    caption: id,
    at: new Date(Date.parse(first.at) + i * 86_400_000).toISOString(),
  }));
  return plan;
}

test("all dates appear in the calendar exactly once across competing workers and replay", async () => {
  const plan = await threeDays();
  const id = await start(userId, plan);
  await Promise.all([runSeries(id), runSeries(id)]);
  await runSeries(await start(userId, plan));
  expect(await prisma.post.findMany({ where: { userId }, orderBy: { scheduledFor: "asc" } })).toMatchObject(
    plan.rows.map((row) => ({ status: "scheduled", message: row.caption, scheduledFor: new Date(row.at) })),
  );
});
test("a pending render does not block later dates and completing it keeps the last calendar slot", async () => {
  const plan = await threeDays();
  const id = await start(userId, plan);
  (assets as jest.Mock).mockResolvedValueOnce(null);
  await runSeries(id);
  expect(await prisma.post.count({ where: { userId } })).toBe(2);
  const clock = jest.spyOn(Date, "now").mockReturnValue(Date.now() + 65_000);
  try {
    await runSeries(id);
  } finally {
    clock.mockRestore();
  }
  expect(await prisma.mediaSeries.findUniqueOrThrow({ where: { id } })).toMatchObject({
    status: "done",
    lastSlot: new Date(plan.rows[2].at),
  });
  expect(await prisma.post.count({ where: { userId } })).toBe(3);
});
test("a blocked second date leaves the third scheduled and retry only creates the missing post", async () => {
  const plan = await threeDays();
  const id = await start(userId, plan);
  const image = [
    { id: "f", url: "https://media.example.invalid/one.jpg", type: "image", filename: "shoot.jpg", size: 67 },
  ];
  (assets as jest.Mock).mockResolvedValueOnce(image).mockRejectedValueOnce(new Error("broken file"));
  await runSeries(id);
  expect(await prisma.post.findMany({ where: { userId }, orderBy: { scheduledFor: "asc" } })).toMatchObject([
    { message: "a" },
    { message: "c" },
  ]);
  expect(await prisma.mediaSeries.findUnique({ where: { id } })).toMatchObject({
    status: "failed",
    queue: [{ row: { caption: "b" } }],
  });
  await control(userId, id, "resume");
  await runSeries(id);
  expect(await prisma.post.count({ where: { userId } })).toBe(3);
});

test("a recurring photo filter intersects album membership, skips used photos and never fills gaps with nonmatches", async () => {
  const plan = await input(false, true);
  plan.config.repeat!.query = "beach";
  (seriesRpc as jest.Mock).mockResolvedValue({
    sections: [{ id: "s", photos: ["a", "b", "c"].map((id) => ({ id, key: id })) }],
  });
  const id = await start(userId, plan);
  await runSeries(id);
  await prisma.mediaSeries.update({
    where: { id },
    data: { lastSlot: new Date(Date.now() - 3_600_000), nextAt: new Date(0) },
  });
  (library as jest.Mock).mockResolvedValueOnce({ ids: ["a", "outside"] });
  await runSeries(id);
  expect(await prisma.mediaSeries.findUnique({ where: { id } })).toMatchObject({ status: "waiting" });
  await control(userId, id, "resume");
  (library as jest.Mock).mockResolvedValueOnce({ ids: ["c", "outside"] });
  await runSeries(id);
  const outputs = await prisma.mediaSeriesOutput.findMany({ where: { seriesId: id }, orderBy: { slot: "asc" } });
  expect(outputs.map((output) => output.assetIds)).toEqual([["a"], ["c"]]);
});

test("a workspace album is version checked, delivered to multiple destinations and replayed once", async () => {
  const plan = await input(true);
  const workspaceId = plan.config.workspaceId!;
  const second = await prisma.connectedAccount.create({
    data: {
      workspaceId,
      userId,
      platform: "x",
      platformAccountId: "two",
      accessToken: "fixture",
      displayName: "Second",
    },
  });
  const albumId = randomUUID();
  const ids = [plan.rows[0].accountId, second.id];
  plan.config = { ...plan.config, accountIds: ids, albumId, scoped: true };
  plan.revision = 1;
  plan.albumVersion = 2;
  await prisma.seriesAlbum.create({ data: { workspaceId, albumId, settings: {} } });
  (seriesRpc as jest.Mock).mockResolvedValue({
    series: true,
    version: 2,
    complete: true,
    sections: [{ id: "s", photos: [{ id: "a", key: "a" }] }],
  });
  await expect(start(userId, { ...plan, albumVersion: 1 })).rejects.toThrow("album changed");
  await expect(start(userId, { ...plan, rows: [{ ...plan.rows[0], assetIds: ["b"] }] })).rejects.toThrow("Review all");
  const id = await start(userId, plan);
  expect(await start(userId, plan)).toBe(id);
  await expect(start(userId, { ...plan, requestKey: randomUUID() })).rejects.toThrow("series changed");
  await expect(control(userId, id, "pause", null)).rejects.toThrow();
  await runSeries(id);
  expect(assets).toHaveBeenCalledWith(
    userId,
    expect.anything(),
    ["linkedin", "x"],
    workspaceId,
    expect.objectContaining({ originals: expect.arrayContaining([expect.objectContaining({ id: "a" })]) }),
  );
  const run = await prisma.mediaSeries.findUniqueOrThrow({ where: { id } });
  expect(run.error).toBeNull();
  expect(run.status).toBe("done");
  expect(await prisma.teamPost.count({ where: { workspaceId } })).toBe(1);
  const post = await prisma.teamPost.findFirstOrThrow({ where: { workspaceId } });
  expect(post.variants).toEqual(ids.map((accountId) => expect.objectContaining({ accountId })));
  await prisma.teamWorkspace.delete({ where: { id: workspaceId } });
  expect(await prisma.seriesAlbum.count({ where: { albumId } })).toBe(0);
});

test.each([true, false])(
  "in-album changes reuse posts, reject stale revisions and preserve approvals (team %s)",
  async (team) => {
    const source = await input(team);
    const { workspaceId } = source.config;
    const id = "days:" + randomUUID();
    const [row] = source.rows;
    const plan = dayPlan.parse({
      albumId: "album",
      zone: "UTC",
      name: "Trip",
      size: 3,
      accountIds: [row.accountId],
      action: team ? "review" : "schedule",
      rows: [row, { ...row, at: new Date(Date.now() + 86_400_000).toISOString(), assetIds: ["b"] }],
    });
    (seriesRpc as jest.Mock).mockResolvedValue({
      sections: [{ id: "s", photos: ["a", "b", "c"].map((id) => ({ id, key: id })) }],
    });
    const opening = ["Choose two days of scenery", "I picked one photo per day."];
    const conversation = (groups: string[][]) => ({
      messages: [
        { role: "user", content: opening[0] },
        { role: "assistant", content: opening[1], matches: { jobId: "origin", groups } },
      ],
    });
    const saveFromAlbum = () => saveDays(userId, workspaceId, { id, revision: 0, plan, originJob: "origin" });
    (library as jest.Mock).mockResolvedValueOnce(conversation([["c"]]));
    await expect(saveFromAlbum()).rejects.toThrow("original selection has changed");
    (library as jest.Mock).mockResolvedValueOnce(conversation(plan.rows.map((r) => r.assetIds)));
    const original = await saveFromAlbum();
    expect(original.messages).toEqual(opening);
    expect(library).toHaveBeenCalledWith(userId, { action: "conversation", albumId: plan.albumId }, workspaceId);
    expect(await listDays(userId, workspaceId ? null : "another")).toEqual([]);
    const request = {
      action: "dayAgent" as const,
      draft: { id, revision: original.revision },
      plan,
      prompt: "Keep these photos",
      focus: 1,
      previous: ["foreign"],
    };
    (seriesRpc as jest.Mock).mockResolvedValueOnce({ answer: "Kept.", groups: plan.rows.map((r) => r.assetIds) });
    const result = await dayAgent(userId, workspaceId, request);
    expect(seriesRpc).toHaveBeenCalledWith(
      userId,
      expect.objectContaining({ action: "selectDays", previous: opening }),
      workspaceId,
    );
    await expect(dayAgent(userId, workspaceId, request)).rejects.toThrow("series changed");
    const started = await scheduleDays(userId, workspaceId, id, result.saved!.revision);
    await expect(deleteDayDraft(userId, workspaceId, id, original.revision)).rejects.toThrow("series changed");
    await expect(deleteDayDraft(userId, workspaceId, id, started.revision)).rejects.toThrow("series changed");
    const prepare = jest.mocked(assets);
    const mocked = prepare.getMockImplementation()!;
    prepare.mockImplementationOnce(async (...args) => {
      await args[4]?.progress?.(1);
      const [inProgress] = await summaries(userId, workspaceId, started.runId);
      expect(inProgress.pending).toMatchObject([
        { day: 1, prepared: 1, total: 1 },
        { day: 2, total: 1 },
      ]);
      return mocked(...args);
    });
    await runSeries(started.runId);
    const outputs = () =>
      prisma.mediaSeriesOutput.findMany({ where: { seriesId: started.runId }, orderBy: { slot: "asc" } });
    const before = await outputs();
    expect(before).toHaveLength(2);
    const change = (assetIds: string[]) =>
      selectionTool(userId, "set_series_days", {
        id,
        workspaceId: workspaceId ?? undefined,
        revision: started.revision,
        changes: [{ day: 1, assetIds }],
      });
    await expect(change(["foreign"])).rejects.toThrow();
    await expect(change(["b"])).rejects.toThrow();
    await change(["a", "c"]);
    await expect(change(["a"])).rejects.toThrow();
    await expect(scheduleDays(userId, workspaceId, id, started.revision)).rejects.toThrow();
    const [updated] = await listDays(userId, workspaceId, id);
    expect(updated.messages).toEqual([...opening, "Keep these photos", "Kept."]);
    expect(await outputs()).toEqual(before);
    const next = await scheduleDays(userId, workspaceId, id, updated.revision);
    const [revising] = await summaries(userId, workspaceId, next.runId);
    expect(revising.count).toBe(1);
    expect(revising.pending).toHaveLength(1);
    await runSeries(next.runId);
    const after = await outputs();
    expect(after.map((o) => o.postId)).toEqual(before.map((o) => o.postId));
    expect(after[0].assetIds).toEqual(["a", "c"]);
    expect(after[1]).toEqual(before[1]);
    if (team) {
      expect(await prisma.teamPost.count({ where: { workspaceId: workspaceId!, state: { kind: "review" } } })).toBe(2);
      expect(await prisma.post.count({ where: { userId } })).toBe(0);
    } else {
      expect(await prisma.post.count({ where: { userId } })).toBe(2);
      await prisma.post.update({ where: { id: after[0].postId }, data: { message: "External edit" } });
      const edited = await saveDays(userId, null, { ...next, plan });
      await scheduleDays(userId, null, id, edited.revision);
      await runSeries(next.runId);
      const changed = await prisma.post.findUnique({ where: { id: after[0].postId } });
      expect(changed?.message).toBe("External edit");
      expect(await outputs()).toEqual(after);
      await prisma.post.delete({ where: { id: after[0].postId } });
      const [history] = await summaries(userId, workspaceId, next.runId);
      expect(history.outputs).toMatchObject([
        { day: 1, missing: true },
        { day: 2, missing: false },
      ]);
    }
  },
);

test("seeds unique album photos, supports flexible days and creates a 13-section draft without scheduling", async () => {
  const ids = Array.from({ length: 65 }, (_, i) => "image" + i);
  const groups = Array.from({ length: 13 }, (_, i) => ids.slice(i * 5, i * 5 + 5));
  const photos = ids.map((id) => ({ id, key: id }));
  (seriesRpc as jest.Mock).mockResolvedValue({ sections: [{ id: "s", photos: [photos[0], ...photos] }] });
  const first = "2030-01-01T10:00:00.000Z";
  const plan = newPlan("Japan", "album", "UTC", first, [[], [], []], false);
  const a = await saveDays(userId, null, { id: "days:" + randomUUID(), plan, revision: 0, seed: true });
  expect(a.plan.rows.map((r) => r.assetIds.length)).toEqual([3, 3, 3]);
  expect(a.plan.rows.flatMap((r) => r.assetIds)).toEqual(ids.slice(0, 9));
  const bigger = togglePhoto({ ...a.plan, size: 3 }, 0, ids[9]);
  expect(bigger.rows[0].assetIds.length).toBe(4);
  expect(resize(bigger, 4).rows[3].assetIds).toEqual([]);
  const draft = await selectionTool(userId, "create_post_series", {
    albumId: "album",
    name: "Japan",
    first,
    zone: "UTC",
    groups,
  });
  expect(draft).toMatchObject({ days: groups.map((assetIds, i) => ({ day: i + 1, assetIds })) });
  expect(await prisma.mediaSeries.count({ where: { userId } })).toBe(0);
});

test.each([true, false])(
  "only the creator can delete an unfinished series at the current revision (team %s)",
  async (team) => {
    const {
      config: { workspaceId },
    } = await input(team);
    const id = "days:" + randomUUID();
    const plan = newPlan("Trip", "album", "UTC", "2030-01-01T10:00:00.000Z", [["a"]], team);
    (seriesRpc as jest.Mock).mockResolvedValue({ sections: [{ id: "s", photos: [{ id: "a", key: "a" }] }] });
    const original = await saveDays(userId, workspaceId, { id, revision: 0, plan });
    const updated = await saveDays(userId, workspaceId, original);
    await expect(deleteDayDraft(userId, workspaceId, id, original.revision)).rejects.toThrow("series changed");
    await expect(deleteDayDraft("other-user", workspaceId, id, updated.revision)).rejects.toThrow("series changed");
    await expect(deleteDayDraft(userId, team ? null : "other-workspace", id, updated.revision)).rejects.toThrow(
      "series changed",
    );
    expect(await listDays(userId, workspaceId, id)).toHaveLength(1);
    (seriesRpc as jest.Mock).mockClear();
    await deleteDayDraft(userId, workspaceId, id, updated.revision);
    expect(await listDays(userId, workspaceId, id)).toEqual([]);
    await expect(saveDays(userId, workspaceId, updated)).rejects.toThrow("series changed");
    expect(seriesRpc).not.toHaveBeenCalled();
  },
);

test.each([true, false])(
  "deleting a ready series preserves the individual posts and media links (team %s)",
  async (team) => {
    const source = await input(team);
    const { workspaceId } = source.config;
    const id = "days:" + randomUUID();
    const plan = dayPlan.parse({
      name: "Japan",
      albumId: "album",
      zone: "UTC",
      size: 3,
      accountIds: [source.rows[0].accountId],
      action: "draft",
      rows: [source.rows[0]],
    });
    (seriesRpc as jest.Mock).mockResolvedValue({ sections: [{ id: "s", photos: [{ id: "a", key: "a" }] }] });
    const saved = await saveDays(userId, workspaceId, { id, revision: 0, plan });
    const started = await scheduleDays(userId, workspaceId, id, saved.revision);
    await expect(deleteDayDraft(userId, workspaceId, id, started.revision)).rejects.toThrow("series changed");
    await runSeries(started.runId);
    const [run] = await summaries(userId, workspaceId);
    expect(run).toMatchObject({ status: "done", action: "draft", hasDrafts: true });
    const output = await prisma.mediaSeriesOutput.findFirstOrThrow({ where: { seriesId: started.runId } });
    await expect(deleteDayDraft(userId, workspaceId, id, saved.revision)).rejects.toThrow("series changed");
    await deleteDayDraft(userId, workspaceId, id, started.revision);
    expect(await listDays(userId, workspaceId)).toEqual([]);
    expect(await summaries(userId, workspaceId)).toEqual([]);
    expect(await prisma.mediaSeriesOutput.findUnique({ where: { id: output.id } })).toEqual(output);
    if (team)
      expect(
        await prisma.teamPost.findUnique({ where: { id: output.postId }, include: { state: true } }),
      ).toMatchObject({ state: { kind: "draft" } });
    else expect(await prisma.post.findUnique({ where: { id: output.postId } })).toMatchObject({ status: "draft" });
  },
);
