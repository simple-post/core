jest.mock("@/lib/auth/auth", () => jest.requireActual("./support/mocks").authModule());
jest.mock("@/lib/oauth/credential-health", () => jest.requireActual("./support/mocks").credentialHealthModule());
jest.mock("@simple-post/sdk", () => ({
  ...jest.requireActual("./support/mocks").sdkModule(),
  // The fixture video does not exist, so it cannot be inspected.
  hydrateRemoteMediaSizesForAccounts: async () => [],
}));
jest.mock("next/server", () => jest.requireActual("./support/mocks").nextServerModule());

import { readFileSync } from "node:fs";
import path from "node:path";

import { prisma } from "@/lib/prisma";
import { createWorkspace } from "@/lib/workspaces/access";

import {
  connectAccount,
  createUser,
  errorText,
  futureAt,
  mcp,
  mintMcpToken,
  removeUsers,
  setFileEnv,
  web,
} from "./support/harness";
import { OWNED_MEDIA_BASE, ownedMedia } from "./support/parity-posts";

import type { Prisma } from "@prisma/client";

setFileEnv({
  S3_STORAGE_ACCESS_KEY_ID: "offline",
  S3_STORAGE_SECRET_ACCESS_KEY: "offline",
  S3_STORAGE_REGION: "us-east-1",
  S3_STORAGE_BUCKET: "offline",
  S3_STORAGE_BASE_URL: OWNED_MEDIA_BASE,
});
const userId = "youtube-calendar";
const x = `${userId}-x`;
const channel = `${userId}-channel`;
const at = futureAt(3);
const day = { view: "day", date: at.slice(0, 10), timeZone: "UTC" };

type Entry = { kind: string; postId: string | null; platforms: string[]; errorMessage: string | null };
type Schedule = { days: { entries: Entry[] }[]; summary: Record<string, number> };
const entries = (schedule: Schedule) =>
  Object.fromEntries(
    schedule.days.flatMap(({ entries: list }) =>
      list.flatMap((entry) => (entry.postId ? [[entry.postId, entry]] : [])),
    ),
  ) as Record<string, Entry>;

async function schedulePost(id: string, accountIds: string[], data: Partial<Prisma.PostUncheckedCreateInput> = {}) {
  return prisma.post.create({
    data: {
      id,
      userId,
      status: "scheduled",
      message: `Message of ${id}`,
      scheduledFor: at,
      ...data,
      accounts: { connect: accountIds.map((accountId) => ({ id: accountId })) },
    },
  });
}

beforeEach(async () => {
  await removeUsers([userId]);
  await createUser(userId, { features: ["TEAM_WORKSPACES"] });
  await connectAccount(userId, x, "x");
  await connectAccount(userId, channel, "youtube");
});
afterAll(async () => {
  await prisma.publishCheckpoint.deleteMany({ where: { accountId: channel } });
  await removeUsers([userId]);
  await prisma.$disconnect();
});

it("shows posts with YouTube in the web and chat calendars, and lets only the web app change them", async () => {
  await schedulePost("yc-x", [x]);
  await schedulePost("yc-video", [channel, x]);
  await schedulePost("yc-failed", [channel], { status: "failed", errorMessage: "Said by YouTube" });

  const from = `${day.date}T00:00:00.000Z`;
  const calendar = await web(userId).get<{ posts: { id: string }[] }>(
    `/api/v1/posts/calendar?${new URLSearchParams({ from, to: new Date(Date.parse(from) + 86_400_000).toISOString() })}`,
  );
  expect(calendar.posts.map(({ id }) => id).sort()).toEqual(["yc-failed", "yc-video", "yc-x"]);

  const client = mcp(await mintMcpToken(userId));
  for (const tool of ["get_schedule", "show_schedule"]) {
    const schedule = await client.call<Schedule>(tool, day);
    const shown = entries(schedule);
    expect(shown["yc-x"].platforms).toEqual(["x"]);
    expect([...shown["yc-video"].platforms].sort()).toEqual(["x", "youtube"]);
    expect(shown["yc-failed"].platforms).toEqual(["youtube"]);
    expect(schedule.summary).toMatchObject({ scheduledCount: 2, failedCount: 1 });
    expect(JSON.stringify(schedule)).not.toContain("Said by YouTube");
  }
  const edit = await client.raw("update_scheduled_post", { postId: "yc-video", message: "Changed in chat" });
  expect(edit.isError).toBe(true);
  expect(errorText(edit)).toContain("Google requires SimplePost to keep YouTube");
  expect(errorText(edit)).toContain("/posts/yc-video");
});

const SECRETS = ["Said by YouTube", "native-video", "youtu.be"];
type Listed = {
  posts: {
    id: string;
    status: string;
    message: string;
    errorMessage: string | null;
    accounts: { platform: string }[];
  }[];
};

async function savedPosts() {
  const completedAt = new Date().toISOString();
  const video = { accountId: channel, platform: "youtube", success: true, completedAt };
  const tweet = { accountId: x, platform: "x", success: true, completedAt, postUrl: "https://x.com/i/1" };
  await schedulePost("yc-draft", [channel], { status: "draft", scheduledFor: null });
  await schedulePost("yc-scheduled", [channel, x]);
  await schedulePost("yc-posted", [channel, x], {
    status: "published",
    publishedAt: new Date(),
    accountResults: {
      [channel]: { ...video, postId: "native-video", postUrl: "https://youtu.be/native-video" },
      [x]: tweet,
    },
  });
  await schedulePost("yc-failed", [channel, x], {
    status: "failed",
    errorMessage: "youtube: Said by YouTube; x: Said by X",
    errorDetails: { failedPlatforms: [{ platform: "youtube", message: "Said by YouTube" }] },
    accountResults: {
      [channel]: { ...video, success: false, message: "Said by YouTube" },
      [x]: { ...tweet, success: false, postUrl: undefined, message: "Said by X" },
    },
  });
}

it("lets chat inspect, list and preview every saved post with YouTube, without what YouTube returned", async () => {
  await savedPosts();
  const client = mcp(await mintMcpToken(userId));
  const statuses = { "yc-draft": "draft", "yc-scheduled": "scheduled", "yc-posted": "posted", "yc-failed": "failed" };

  const seen: unknown[] = [];
  for (const [id, status] of Object.entries(statuses)) {
    const result = await client.raw("inspect_posts", { postId: id });
    expect(result.isError).toBeFalsy();
    const { posts } = result.structuredContent as Listed;
    expect(posts).toMatchObject([{ id, status, message: `Message of ${id}` }]);
    expect(posts[0].accounts.map(({ platform }) => platform)).toContain("youtube");
    expect(errorText(result)).toContain(`/posts/${id}`);

    const preview = await client.raw("show_post_preview", { postId: id });
    expect(preview.isError).toBeFalsy();
    expect(preview.structuredContent).toMatchObject({
      previews: expect.arrayContaining([expect.objectContaining({ platform: "youtube", accountLabel: "YouTube" })]),
    });
    seen.push(result, preview);
  }
  const all = await client.call<Listed>("inspect_posts", {});
  expect(all.posts.map(({ id }) => id).sort()).toEqual(Object.keys(statuses).sort());
  for (const status of ["drafts", "scheduled", "posted", "failed"]) {
    const listed = await client.call<Listed>("inspect_posts", { status });
    expect(listed.posts).toHaveLength(1);
  }

  const failed = all.posts.find(({ id }) => id === "yc-failed");
  expect(failed?.errorMessage).toContain("Said by X");
  for (const secret of SECRETS) expect(JSON.stringify([seen, all])).not.toContain(secret);

  for (const tool of ["update_scheduled_post", "discard_scheduled_post"]) {
    const change = await client.raw(tool, { postId: "yc-scheduled", message: "Changed" });
    expect(change.isError).toBe(true);
    expect(errorText(change)).toContain("Google requires SimplePost to keep YouTube");
  }
  expect(await prisma.post.findUnique({ where: { id: "yc-scheduled" } })).toMatchObject({
    message: "Message of yc-scheduled",
  });
});

it("shows the same posts to API clients, and everything to the web app", async () => {
  await savedPosts();
  const token = await mintMcpToken(userId);
  const external = async (url: string) => {
    const response = await web(userId).request<never>("GET", url, undefined, { authorization: `Bearer ${token}` });
    expect(response.status).toBe(200);
    return response.body;
  };
  const list = (await external("/api/v1/posts")) as { posts: { id: string; platforms: string[] }[] };
  expect(list.posts).toHaveLength(4);
  expect(list.posts.every(({ platforms }) => platforms.includes("youtube"))).toBe(true);
  const single = await external("/api/v1/posts/yc-posted");
  expect(single).toMatchObject({
    post: {
      accountResults: { [channel]: { platform: "youtube", success: true }, [x]: { postUrl: "https://x.com/i/1" } },
    },
  });
  for (const secret of SECRETS) expect(JSON.stringify([list, single])).not.toContain(secret);

  const own = await web(userId).get("/api/v1/posts/yc-posted");
  expect(JSON.stringify(own)).toContain("https://youtu.be/native-video");
});

it("keeps a post scheduled in chat visible there after YouTube is added in the web app", async () => {
  const client = mcp(await mintMcpToken(userId));
  const created = await client.raw("create_post", {
    message: "Cross-post",
    accountIds: [x, channel],
    postingMode: "schedule",
    scheduledFor: at,
  });
  expect(created.isError).toBeFalsy();
  const { id } = (created.structuredContent as { post: { id: string } }).post;
  expect(errorText(created)).toContain("YouTube was skipped");
  expect(errorText(created)).toContain(`/posts/${id}`);

  const media = [ownedMedia(userId, "video", "v.mp4")];
  await web(userId).patch(`/api/v1/posts/${id}`, { accountIds: [x, channel], media });

  const inspected = await client.call<Listed>("inspect_posts", { postId: id });
  expect(inspected.posts[0].accounts.map(({ platform }) => platform).sort()).toEqual(["x", "youtube"]);
  expect([...entries(await client.call<Schedule>("get_schedule", day))[id].platforms].sort()).toEqual(["x", "youtube"]);
});

it("shows planned team posts with YouTube", async () => {
  const workspace = await createWorkspace(
    { id: userId, name: userId, email: `${userId}@example.invalid`, emailVerified: true },
    { name: "Video team", icon: "V", description: "" },
  );
  const state = await prisma.teamState.findFirstOrThrow({ where: { workspaceId: workspace.id, kind: "draft" } });
  const variant = (platform: string) => ({ platform, accountId: null, caption: platform, fileIds: [], options: {} });
  for (const platform of ["x", "youtube"])
    await prisma.teamPost.create({
      data: {
        id: `yc-team-${platform}`,
        workspaceId: workspace.id,
        stateId: state.id,
        title: platform,
        plannedAt: at,
        variants: [variant(platform)],
      },
    });

  const client = mcp(await mintMcpToken(userId));
  const shown = entries(await client.call<Schedule>("get_schedule", { ...day, workspaceId: workspace.id }));
  expect(shown["yc-team-x"].platforms).toEqual(["x"]);
  expect(shown["yc-team-youtube"]).toMatchObject({ platforms: ["youtube"] });
  const read = await client.raw("get_team_workspace", { workspaceId: workspace.id });
  expect(read.isError).toBeFalsy();
  expect(JSON.stringify(read)).toContain("yc-team-youtube");
});

it("keeps videos public that were scheduled before Private became the default", async () => {
  const rule = { frequency: "week", interval: 1, count: null, until: null, timeZone: "UTC" };
  await schedulePost("yc-none", [channel, x]);
  await schedulePost("yc-title", [channel, x], {
    accountOptions: { [channel]: { title: "Kept" }, [x]: { replySettings: "following" } },
  });
  await schedulePost("yc-private", [channel], { accountOptions: { [channel]: { privacyStatus: "private" } } });
  await schedulePost("yc-timed", [channel], { accountOptions: { [channel]: { publishAt: at } } });
  await schedulePost("yc-only-x", [x]);
  await schedulePost("yc-draft", [channel], { status: "draft" });
  await schedulePost("yc-published", [channel], { status: "published" });
  await schedulePost("yc-repeats", [channel], { status: "published", repeatRule: rule });
  await schedulePost("yc-uploading", [channel]);
  await schedulePost("yc-rejected", [channel]);
  await prisma.publishCheckpoint.createMany({
    data: [
      ["yc-uploading", "unknown"],
      ["yc-rejected", "failed"],
    ].map(([postId, state]) => ({
      postId,
      accountId: channel,
      operation: "post",
      segment: 0,
      fingerprint: "fixture",
      state,
    })),
  });
  const read = async () => {
    const posts = await prisma.post.findMany({ where: { userId }, select: { id: true, accountOptions: true } });
    return Object.fromEntries(posts.map((post) => [post.id, post.accountOptions]));
  };

  const migration = readFileSync(
    path.join(process.cwd(), "prisma/migrations/20261226150000_scheduled_youtube_public/migration.sql"),
    "utf8",
  );
  await prisma.$executeRawUnsafe(migration);

  const isPublic = { [channel]: { privacyStatus: "public" } };
  const expected = {
    "yc-none": isPublic,
    "yc-title": { [channel]: { title: "Kept", privacyStatus: "public" }, [x]: { replySettings: "following" } },
    "yc-private": { [channel]: { privacyStatus: "private" } },
    "yc-timed": { [channel]: { publishAt: at } },
    "yc-only-x": null,
    "yc-draft": null,
    "yc-published": null,
    "yc-repeats": isPublic,
    "yc-uploading": null,
    "yc-rejected": isPublic,
  };
  expect(await read()).toEqual(expected);
  await prisma.$executeRawUnsafe(migration);
  expect(await read()).toEqual(expected);
});
