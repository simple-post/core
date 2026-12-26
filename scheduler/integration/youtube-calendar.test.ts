jest.mock("@/lib/auth/auth", () => jest.requireActual("./support/mocks").authModule());
jest.mock("@/lib/oauth/credential-health", () => jest.requireActual("./support/mocks").credentialHealthModule());
jest.mock("@simple-post/sdk", () => jest.requireActual("./support/mocks").sdkModule());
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
  web,
} from "./support/harness";

import type { Prisma } from "@prisma/client";

const userId = "youtube-calendar";
const x = `${userId}-x`;
const channel = `${userId}-channel`;
const at = futureAt(3);
const day = { view: "day", date: at.slice(0, 10), timeZone: "UTC" };

type Entry = { kind: string; postId: string | null; platforms: string[]; webUrl?: string; errorMessage: string | null };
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

it("shows posts with YouTube in the web and chat calendars, and lets only the web app open them", async () => {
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
    expect(shown["yc-x"].webUrl).toBeUndefined();
    expect([...shown["yc-video"].platforms].sort()).toEqual(["x", "youtube"]);
    expect(shown["yc-video"].webUrl).toMatch(/\/posts\/yc-video$/);
    expect(shown["yc-failed"].webUrl).toMatch(/\/posts\/yc-failed$/);
    expect(schedule.summary).toMatchObject({ scheduledCount: 2, failedCount: 1 });
    expect(JSON.stringify(schedule)).not.toContain("Said by YouTube");
  }
  const edit = await client.raw("update_scheduled_post", { postId: "yc-video", message: "Changed in chat" });
  expect(edit.isError).toBe(true);
  expect(errorText(edit)).toContain("Google requires SimplePost to keep YouTube");
});

it("shows planned team posts with YouTube and links them to their workspace", async () => {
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
  expect(shown["yc-team-x"].webUrl).toBeUndefined();
  expect(shown["yc-team-youtube"]).toMatchObject({ platforms: ["youtube"] });
  expect(shown["yc-team-youtube"].webUrl).toMatch(
    new RegExp(String.raw`/posts/yc-team-youtube\?workspace=${workspace.id}$`),
  );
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
