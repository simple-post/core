import { NextRequest } from "next/server";

import { GET as getCalendar } from "@/app/api/v1/posts/calendar/route";
import { getSchedule } from "@/lib/mcp/tools/schedule";
import { requireReadAuth } from "@/lib/middleware/auth";
import { prisma } from "@/lib/prisma";
import { listThreadsScheduleMarkers, recordThreadsSchedule } from "@/lib/threads-schedule-markers";
import { readWorkspace } from "@/lib/workspaces/access";

jest.mock("@/lib/middleware/auth", () => ({ requireReadAuth: jest.fn() }));

const owner = "threads-calendar-owner";
const other = "threads-calendar-other";
const input = {
  handle: "Creator",
  message: "Sponsor",
  scheduledFor: "2099-01-05T11:00:00+01:00",
  idempotencyKey: "native-1",
};
const instant = new Date(input.scheduledFor);
const after = new Date(instant.getTime() + 1);

beforeEach(async () => {
  await prisma.user.deleteMany({ where: { id: { in: [owner, other] } } });
  await prisma.user.createMany({ data: [owner, other].map((id) => ({ id, name: id, email: `${id}@example.com` })) });
});
afterAll(async () => {
  await prisma.user.deleteMany({ where: { id: { in: [owner, other] } } });
  await prisma.$disconnect();
});

it("records retries once, scoped to the owner, without creating any publishable post", async () => {
  const [a, b] = await Promise.all([recordThreadsSchedule(owner, input), recordThreadsSchedule(owner, input)]);
  expect(a).toEqual(b);
  expect(a.threadsUrl).toBe("https://www.threads.com/@creator");
  await expect(recordThreadsSchedule(owner, { ...input, message: "different" })).rejects.toThrow(
    "different Threads calendar entry",
  );
  await expect(listThreadsScheduleMarkers(other, instant, after)).resolves.toEqual([]);
  const secondOwner = await recordThreadsSchedule(other, input);
  expect(secondOwner.id).not.toBe(a.id);
  await expect(listThreadsScheduleMarkers(owner, instant, after)).resolves.toEqual([
    expect.objectContaining({ id: a.id, message: input.message }),
  ]);
  await expect(listThreadsScheduleMarkers(owner, new Date(instant.getTime() - 1), instant)).resolves.toEqual([]);
  await expect(prisma.post.count({ where: { userId: owner } })).resolves.toBe(0);
});

it("links to the observed post when available and rejects links to another profile or site", async () => {
  for (const postUrl of [
    "https://www.threads.com/@another/post/Ab12",
    "https://example.com/@creator/post/Ab12",
    "https://example.com@threads.net/@creator/post/Ab12",
  ]) {
    await expect(recordThreadsSchedule(owner, { ...input, postUrl })).rejects.toThrow(
      "verified Threads post permalink",
    );
  }
  await expect(
    recordThreadsSchedule(owner, { ...input, postUrl: "https://threads.net/@Creator/post/Ab12/?tracking=test" }),
  ).resolves.toMatchObject({ threadsUrl: "https://www.threads.com/@creator/post/Ab12" });
});

it("shows the recorded schedule at the same instant in the dashboard and MCP calendars", async () => {
  const marker = await recordThreadsSchedule(owner, input);
  jest.mocked(requireReadAuth).mockResolvedValue({ user: { id: owner } } as never);
  const url = new URL("https://simplepost.example/api/v1/posts/calendar");
  url.searchParams.set("from", instant.toISOString());
  url.searchParams.set("to", after.toISOString());
  const response = await getCalendar(new NextRequest(url));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    posts: [],
    threadsSchedules: [{ id: marker.id, scheduledFor: instant.toISOString(), threadsUrl: marker.threadsUrl }],
  });
  const calendar = await getSchedule(owner, { date: "2099-01-05", view: "day", timeZone: "Europe/Berlin" });
  expect(calendar.days[0].entries).toEqual([
    expect.objectContaining({
      kind: "external",
      at: instant.toISOString(),
      postId: null,
      threadsSchedule: { handle: "creator", url: marker.threadsUrl },
    }),
  ]);
});

it("shows workspace markers only in the owning workspace and keeps deliveries separate", async () => {
  const workspace = await prisma.teamWorkspace.create({
    data: {
      name: "Calendar test",
      icon: "calendar",
      description: "",
      creatorId: owner,
      members: { create: { userId: owner, role: "Admin", approver: true } },
    },
  });
  try {
    const marker = await recordThreadsSchedule(owner, input, workspace.id);
    await expect(listThreadsScheduleMarkers(owner, instant, after)).resolves.toEqual([]);
    const actor = { id: owner, name: owner, email: owner + "@example.com", emailVerified: true };
    const dashboard = await readWorkspace(actor, workspace.id);
    expect(dashboard.threadsScheduleMarkers).toEqual([expect.objectContaining({ id: marker.id, handle: "creator" })]);
    expect(dashboard.posts).toHaveLength(0);
    await expect(readWorkspace({ ...actor, id: other }, workspace.id)).rejects.toThrow();
    await expect(recordThreadsSchedule(owner, input)).rejects.toThrow("different Threads calendar entry");
  } finally {
    await prisma.teamWorkspace.delete({ where: { id: workspace.id } });
  }
});
