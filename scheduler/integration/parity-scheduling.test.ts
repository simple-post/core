/* eslint-disable unicorn/no-await-expression-member -- Integration assertions read fields from API responses. */
jest.mock("@/lib/auth/auth", () => jest.requireActual("./support/mocks").authModule());
jest.mock("@/lib/oauth/credential-health", () => jest.requireActual("./support/mocks").credentialHealthModule());
jest.mock("@simple-post/sdk", () => jest.requireActual("./support/mocks").sdkModule());
jest.mock("next/server", () => jest.requireActual("./support/mocks").nextServerModule());

import { prisma } from "@/lib/prisma";
import { createWorkspace } from "@/lib/workspaces/access";
import { modernRequest, POST as mcpRoute } from "@/tests/mcp-request";

import {
  connectAccount,
  createUser,
  errorText,
  mcp,
  mintMcpToken,
  removeUsers,
  setFeatures,
  web,
} from "./support/harness";

import type { Feature } from "@prisma/client";

// Fixed "now" (a Monday). Only Date is faked; real timers keep Prisma working.
const NOW = new Date("2030-03-25T06:00:00.000Z");
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const SCHEDULING_TOOLS = [
  "get_posting_slots",
  "update_posting_slots",
  "get_next_posting_slots",
  "list_post_categories",
  "create_post_category",
  "update_post_category",
  "delete_post_category",
];

const users: string[] = [];

beforeAll(() => {
  jest.useFakeTimers({
    now: NOW,
    doNotFake: [
      "hrtime",
      "nextTick",
      "performance",
      "queueMicrotask",
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "requestIdleCallback",
      "cancelIdleCallback",
      "setImmediate",
      "clearImmediate",
      "setInterval",
      "clearInterval",
      "setTimeout",
      "clearTimeout",
    ],
  });
});
afterEach(() => {
  jest.setSystemTime(NOW);
  jest.restoreAllMocks();
});
afterAll(async () => {
  await removeUsers(users);
  jest.useRealTimers();
  await prisma.$disconnect();
});

/** A user with an X and a LinkedIn account, a web session and an MCP client. */
async function setup(name: string, features: Feature[] = ["BIGBANG"]) {
  const id = `ps-${name}`;
  users.push(id);
  await removeUsers([id]);
  await createUser(id, { features });
  const x = `${id}-x`;
  const li = `${id}-li`;
  await connectAccount(id, x, "x");
  await connectAccount(id, li, "linkedin");
  const token = await mintMcpToken(id);
  const client = mcp(token);
  // MCP payloads come from another realm, which breaks Jest's failure diffs; copy them into this one.
  // eslint-disable-next-line unicorn/prefer-structured-clone -- structuredClone would keep the foreign realm.
  const local = <T>(value: T): T => JSON.parse(JSON.stringify(value));
  const m = {
    call: async <T = Record<string, unknown>>(name: string, args: Record<string, unknown> = {}) =>
      local(await client.call<T>(name, args)),
    raw: async (name: string, args: Record<string, unknown> = {}) => local(await client.raw(name, args)),
    listTools: async () => local(await client.listTools()),
  };
  return { id, x, li, token, w: web(id), m };
}
type Setup = Awaited<ReturnType<typeof setup>>;

type SlotScope = { accountId: string | null; categoryId: string | null; slots: { time: string; weekdays: number[] }[] };
type NextAccount = { accountId: string; platform: string; scheduledFor: string; source: string; localTime?: string };
type NextResult = { timeZone: string; staggered: boolean; accounts: NextAccount[] };
type Category = { id: string; name: string; color: string; position: number; paused: boolean; shuffle: boolean };

const webScopes = async (s: Setup, workspace?: string) =>
  (await s.w.get<{ scopes: SlotScope[] }>(`/api/v1/posting-slots${workspace ? `?workspace=${workspace}` : ""}`)).scopes;
const mcpScopes = async (s: Setup, workspaceId?: string) =>
  (
    await s.m.call<{ scopes: (SlotScope & { categoryName: string | null })[] }>(
      "get_posting_slots",
      workspaceId ? { workspaceId } : {},
    )
  ).scopes.map(({ accountId, categoryId, slots }) => ({ accountId, categoryId, slots }));

/** The web next-slot preview and get_next_posting_slots for the same input. */
async function nextOnBoth(s: Setup, accountIds: string[], extra: { categoryId?: string; timeZone?: string } = {}) {
  const query = new URLSearchParams({ accountIds: accountIds.join(","), ...extra });
  const webResult = await s.w.get<NextResult>(`/api/v1/posting-slots/next?${query}`);
  const mcpResult = await s.m.call<NextResult>("get_next_posting_slots", { accountIds, ...extra });
  const shape = (result: NextResult) => ({
    timeZone: result.timeZone,
    staggered: result.staggered,
    accounts: result.accounts.map(({ accountId, platform, scheduledFor, source }) => ({
      accountId,
      platform,
      scheduledFor,
      source,
    })),
  });
  return { web: shape(webResult), mcp: shape(mcpResult) };
}

const at = (day: string, time: string) => new Date(`${day}T${time}:00.000Z`).toISOString();
const timeOf = (accounts: NextAccount[], accountId: string) =>
  accounts.find((account) => account.accountId === accountId)?.scheduledFor;

async function webCategory(s: Setup, body: Record<string, unknown>) {
  return (await s.w.post<{ category: Category }>("/api/v1/categories", body)).category;
}
async function webPost(s: Setup, body: Record<string, unknown>) {
  return (await s.w.post<{ post: { id: string; scheduledFor: string | null } }>("/api/v1/posts", body)).post;
}
async function storedSchedule(postId: string) {
  const post = await prisma.post.findUniqueOrThrow({
    where: { id: postId },
    select: {
      scheduledFor: true,
      status: true,
      categoryId: true,
      accountSchedules: { select: { accountId: true, scheduledFor: true }, orderBy: { accountId: "asc" } },
    },
  });
  return {
    status: post.status,
    categoryId: post.categoryId,
    scheduledFor: post.scheduledFor?.toISOString() ?? null,
    accountSchedules: post.accountSchedules.map((row) => ({
      accountId: row.accountId,
      scheduledFor: row.scheduledFor.toISOString(),
    })),
  };
}

describe("posting slots", () => {
  it("returns slot scopes written on the web unchanged through get_posting_slots", async () => {
    const s = await setup("slots-web");
    const category = await webCategory(s, { name: "Promo", color: "red" });
    await s.w.put("/api/v1/posting-slots", {
      slots: [
        { time: "18:00", weekdays: [6, 0] },
        { time: "09:00", weekdays: [1, 2, 3, 4, 5] },
      ],
    });
    await s.w.put("/api/v1/posting-slots", { accountId: s.x, slots: [{ time: "10:30", weekdays: ALL_DAYS }] });
    await s.w.put("/api/v1/posting-slots", {
      categoryId: category.id,
      slots: [{ time: "12:00", weekdays: [1, 3, 5] }],
    });
    await s.w.put("/api/v1/posting-slots", {
      categoryId: category.id,
      accountId: s.li,
      slots: [{ time: "07:15", weekdays: [2] }],
    });

    const fromWeb = await webScopes(s);
    expect(fromWeb).toEqual([
      {
        accountId: null,
        categoryId: null,
        slots: [
          { time: "09:00", weekdays: [1, 2, 3, 4, 5] },
          { time: "18:00", weekdays: [0, 6] },
        ],
      },
      { accountId: s.x, categoryId: null, slots: [{ time: "10:30", weekdays: ALL_DAYS }] },
      { accountId: null, categoryId: category.id, slots: [{ time: "12:00", weekdays: [1, 3, 5] }] },
      { accountId: s.li, categoryId: category.id, slots: [{ time: "07:15", weekdays: [2] }] },
    ]);
    expect(await mcpScopes(s)).toEqual(fromWeb);

    const raw = await s.m.call<{ scopes: { categoryId: string | null; categoryName: string | null }[] }>(
      "get_posting_slots",
    );
    expect(raw.scopes.filter((scope) => scope.categoryId).map((scope) => scope.categoryName)).toEqual([
      "Promo",
      "Promo",
    ]);
  });

  it("returns slot scopes written through update_posting_slots unchanged on the web, including replace and clear", async () => {
    const s = await setup("slots-mcp");
    const { category } = await s.m.call<{ category: Category }>("create_post_category", { name: "Tips" });

    // Duplicate times are merged the same way on both clients.
    const general = await s.m.call<{ slots: SlotScope["slots"] }>("update_posting_slots", {
      slots: [
        { time: "09:00", weekdays: [1] },
        { time: "09:00", weekdays: [3, 1] },
      ],
    });
    expect(general.slots).toEqual([{ time: "09:00", weekdays: [1, 3] }]);
    await s.m.call("update_posting_slots", { accountId: s.li, slots: [{ time: "11:00", weekdays: ALL_DAYS }] });
    await s.m.call("update_posting_slots", { categoryId: category.id, slots: [{ time: "14:00", weekdays: [2, 4] }] });

    expect(await webScopes(s)).toEqual([
      { accountId: null, categoryId: null, slots: [{ time: "09:00", weekdays: [1, 3] }] },
      { accountId: s.li, categoryId: null, slots: [{ time: "11:00", weekdays: ALL_DAYS }] },
      { accountId: null, categoryId: category.id, slots: [{ time: "14:00", weekdays: [2, 4] }] },
    ]);
    expect((await s.w.get<{ slots: SlotScope["slots"] }>("/api/v1/posting-slots")).slots).toEqual([
      { time: "09:00", weekdays: [1, 3] },
    ]);

    // Replace one scope; the others are untouched.
    await s.m.call("update_posting_slots", { accountId: s.li, slots: [{ time: "16:45", weekdays: [5] }] });
    // Clear the category scope through MCP and the account scope through the web.
    await s.m.call("update_posting_slots", { categoryId: category.id, slots: [] });
    expect(await webScopes(s)).toEqual([
      { accountId: null, categoryId: null, slots: [{ time: "09:00", weekdays: [1, 3] }] },
      { accountId: s.li, categoryId: null, slots: [{ time: "16:45", weekdays: [5] }] },
    ]);
    await s.w.put("/api/v1/posting-slots", { accountId: s.li, slots: [] });
    expect(await mcpScopes(s)).toEqual([
      { accountId: null, categoryId: null, slots: [{ time: "09:00", weekdays: [1, 3] }] },
    ]);
    expect(await webScopes(s)).toEqual(await mcpScopes(s));
  });

  it("shares team workspace slot scopes between both clients without touching Personal slots", async () => {
    const s = await setup("slots-team", ["BIGBANG", "TEAM_WORKSPACES"]);
    const { id: workspaceId } = await createWorkspace(
      { id: s.id, name: s.id, email: `${s.id}@example.invalid`, emailVerified: true },
      { name: "PS team", icon: "P", description: "" },
    );
    const teamAccount = `${s.id}-team-x`;
    await connectAccount(s.id, teamAccount, "x", { workspaceId });
    await s.w.put("/api/v1/posting-slots", { slots: [{ time: "08:00", weekdays: ALL_DAYS }] });

    await s.w.put(`/api/v1/posting-slots?workspace=${workspaceId}`, { slots: [{ time: "13:00", weekdays: [1] }] });
    await s.m.call("update_posting_slots", {
      workspaceId,
      accountId: teamAccount,
      slots: [{ time: "17:30", weekdays: [2] }],
    });

    const expected = [
      { accountId: null, categoryId: null, slots: [{ time: "13:00", weekdays: [1] }] },
      { accountId: teamAccount, categoryId: null, slots: [{ time: "17:30", weekdays: [2] }] },
    ];
    expect(await webScopes(s, workspaceId)).toEqual(expected);
    expect(await mcpScopes(s, workspaceId)).toEqual(expected);
    const personal = [{ accountId: null, categoryId: null, slots: [{ time: "08:00", weekdays: ALL_DAYS }] }];
    expect(await webScopes(s)).toEqual(personal);
    expect(await mcpScopes(s)).toEqual(personal);
  });
});

describe("next slot", () => {
  it("returns the same next slot per account on both clients when scheduled posts occupy slots", async () => {
    const s = await setup("next-busy");
    await s.w.put("/api/v1/posting-slots", { slots: [{ time: "09:00", weekdays: ALL_DAYS }] });
    await s.m.call("update_posting_slots", { accountId: s.li, slots: [{ time: "11:00", weekdays: ALL_DAYS }] });
    // Staggered post: X today 09:00, LinkedIn tomorrow 11:00.
    await webPost(s, {
      message: "Staggered",
      accountIds: [s.x, s.li],
      postingMode: "schedule",
      accountSchedules: [
        { accountId: s.x, scheduledFor: at("2030-03-25", "09:00") },
        { accountId: s.li, scheduledFor: at("2030-03-26", "11:00") },
      ],
    });
    // Plain post on X tomorrow 09:00.
    await webPost(s, {
      message: "Plain",
      accountIds: [s.x],
      postingMode: "schedule",
      scheduledFor: at("2030-03-26", "09:00"),
    });

    const { web: fromWeb, mcp: fromMcp } = await nextOnBoth(s, [s.x, s.li]);
    expect(fromMcp).toEqual(fromWeb);
    expect(fromWeb).toEqual({
      timeZone: "UTC",
      staggered: true,
      accounts: [
        { accountId: s.x, platform: "x", scheduledFor: at("2030-03-27", "09:00"), source: "general" },
        { accountId: s.li, platform: "linkedin", scheduledFor: at("2030-03-25", "11:00"), source: "account" },
      ],
    });
  });

  it("uses a category's own slots the same way on both clients", async () => {
    const s = await setup("next-category");
    await s.w.put("/api/v1/posting-slots", { slots: [{ time: "09:00", weekdays: ALL_DAYS }] });
    const category = await webCategory(s, { name: "Launches" });
    await s.w.put("/api/v1/posting-slots", { categoryId: category.id, slots: [{ time: "15:00", weekdays: [1, 3] }] });
    await s.m.call("update_posting_slots", {
      categoryId: category.id,
      accountId: s.li,
      slots: [{ time: "16:00", weekdays: [2] }],
    });
    // Category post occupies today's 15:00 on X.
    await webPost(s, {
      message: "Taken",
      accountIds: [s.x],
      categoryId: category.id,
      postingMode: "schedule",
      scheduledFor: at("2030-03-25", "15:00"),
    });

    const { web: fromWeb, mcp: fromMcp } = await nextOnBoth(s, [s.x, s.li], { categoryId: category.id });
    expect(fromMcp).toEqual(fromWeb);
    expect(fromWeb.accounts).toEqual([
      { accountId: s.x, platform: "x", scheduledFor: at("2030-03-27", "15:00"), source: "category" },
      { accountId: s.li, platform: "linkedin", scheduledFor: at("2030-03-26", "16:00"), source: "category_account" },
    ]);
  });

  it("returns the same next slot on both clients for a paused category", async () => {
    const s = await setup("next-paused");
    const category = await webCategory(s, { name: "Seasonal" });
    await s.w.put("/api/v1/posting-slots", { categoryId: category.id, slots: [{ time: "20:00", weekdays: [4] }] });
    await s.m.call("update_post_category", { categoryId: category.id, paused: true });

    const { web: fromWeb, mcp: fromMcp } = await nextOnBoth(s, [s.x], { categoryId: category.id });
    expect(fromMcp).toEqual(fromWeb);
    expect(fromWeb.accounts).toEqual([
      { accountId: s.x, platform: "x", scheduledFor: at("2030-03-28", "20:00"), source: "category" },
    ]);
  });

  it("picks one of the free slots inside the shuffle window on both clients", async () => {
    const s = await setup("next-shuffle");
    const category = await webCategory(s, { name: "Evergreen", shuffle: true });
    await s.w.put("/api/v1/posting-slots", { categoryId: category.id, slots: [{ time: "09:00", weekdays: ALL_DAYS }] });
    await webPost(s, {
      message: "Taken",
      accountIds: [s.x],
      postingMode: "schedule",
      scheduledFor: at("2030-03-26", "09:00"),
    });
    // Free 09:00 slots from today through the 14-day window, minus the taken one.
    const valid = Array.from({ length: 15 }, (_, day) => new Date(NOW.getTime() + day * 86_400_000))
      .map((date) => at(date.toISOString().slice(0, 10), "09:00"))
      .filter((iso) => iso !== at("2030-03-26", "09:00"));

    const { web: fromWeb, mcp: fromMcp } = await nextOnBoth(s, [s.x], { categoryId: category.id });
    expect(valid).toContain(fromWeb.accounts[0].scheduledFor);
    expect(valid).toContain(fromMcp.accounts[0].scheduledFor);

    // With the same randomness both clients pick the same slot.
    jest.spyOn(Math, "random").mockReturnValue(0.5);
    const seeded = await nextOnBoth(s, [s.x], { categoryId: category.id });
    expect(seeded.mcp).toEqual(seeded.web);
    expect(seeded.web.accounts[0].scheduledFor).toBe(valid[Math.floor(0.5 * valid.length)]);
  });
});

describe("next slot on create", () => {
  it("schedules a next_slot post into the same slots through either client", async () => {
    const s = await setup("create-same");
    const category = await webCategory(s, { name: "Weekly" });
    await s.w.put("/api/v1/posting-slots", { slots: [{ time: "09:00", weekdays: ALL_DAYS }] });
    await s.w.put("/api/v1/posting-slots", {
      categoryId: category.id,
      accountId: s.li,
      slots: [{ time: "12:00", weekdays: [1, 2] }],
    });
    await webPost(s, {
      message: "Busy",
      accountIds: [s.x],
      postingMode: "schedule",
      scheduledFor: at("2030-03-25", "09:00"),
    });
    const body = { message: "Next", accountIds: [s.x, s.li], categoryId: category.id, postingMode: "next_slot" };

    const fromWeb = await storedSchedule((await webPost(s, body)).id);
    await prisma.post.deleteMany({ where: { userId: s.id, message: "Next" } });
    const created = await s.m.call<{ post: { id: string }; nextSlot: { timeZone: string } }>("create_post", body);
    const fromMcp = await storedSchedule(created.post.id);

    expect(fromMcp).toEqual(fromWeb);
    expect(fromWeb).toEqual({
      status: "scheduled",
      categoryId: category.id,
      scheduledFor: at("2030-03-25", "12:00"),
      accountSchedules: [
        { accountId: s.li, scheduledFor: at("2030-03-25", "12:00") },
        { accountId: s.x, scheduledFor: at("2030-03-26", "09:00") },
      ],
    });
    expect(created.nextSlot.timeZone).toBe("UTC");
  });

  it("lets each client see the slot the other client just filled", async () => {
    const s = await setup("create-chain");
    await s.m.call("update_posting_slots", { slots: [{ time: "09:00", weekdays: ALL_DAYS }] });
    const body = { message: "Chain", accountIds: [s.x], postingMode: "next_slot" };

    const first = await webPost(s, body);
    const second = await s.m.call<{ post: { id: string; scheduledFor: string } }>("create_post", body);
    const third = await webPost(s, body);

    expect([first.scheduledFor, second.post.scheduledFor, third.scheduledFor]).toEqual([
      at("2030-03-25", "09:00"),
      at("2030-03-26", "09:00"),
      at("2030-03-27", "09:00"),
    ]);
    const { web: fromWeb, mcp: fromMcp } = await nextOnBoth(s, [s.x]);
    expect(fromMcp).toEqual(fromWeb);
    expect(fromWeb.accounts[0].scheduledFor).toBe(at("2030-03-28", "09:00"));
  });
});

describe("categories", () => {
  const listWeb = async (s: Setup) =>
    (await s.w.get<{ categories: (Category & { postCounts: unknown })[] }>("/api/v1/categories")).categories;
  const listMcp = async (s: Setup) =>
    (await s.m.call<{ categories: (Category & { postCounts: unknown })[] }>("list_post_categories")).categories;

  it("shows categories created and edited on the web identically through list_post_categories", async () => {
    const s = await setup("cat-web");
    const first = await webCategory(s, { name: "News" });
    const second = await webCategory(s, { name: "Tips", color: "teal" });
    await s.w.patch(`/api/v1/categories/${first.id}`, { name: "Announcements", color: "violet" });
    await s.w.patch(`/api/v1/categories/${second.id}`, { paused: true, shuffle: true });
    // Reorder: the settings UI swaps positions.
    await s.w.patch(`/api/v1/categories/${first.id}`, { position: 1 });
    await s.w.patch(`/api/v1/categories/${second.id}`, { position: 0 });
    await webPost(s, { message: "Draft", accountIds: [s.x], categoryId: second.id, postingMode: "draft" });

    const fromWeb = await listWeb(s);
    expect(await listMcp(s)).toEqual(fromWeb);
    expect(fromWeb).toEqual([
      {
        id: second.id,
        name: "Tips",
        color: "teal",
        position: 0,
        paused: true,
        shuffle: true,
        postCounts: { drafts: 1, scheduled: 0, past: 0, failed: 0 },
      },
      expect.objectContaining({ id: first.id, name: "Announcements", color: "violet", position: 1, paused: false }),
    ]);

    await s.w.delete(`/api/v1/categories/${first.id}`);
    expect((await listMcp(s)).map((category) => category.id)).toEqual([second.id]);
  });

  it("shows categories created and edited through MCP identically on the web", async () => {
    const s = await setup("cat-mcp");
    const { category: first } = await s.m.call<{ category: Category }>("create_post_category", {
      name: "Behind the scenes",
      color: "amber",
    });
    const { category: second } = await s.m.call<{ category: Category }>("create_post_category", {
      name: "Promotions",
      paused: true,
    });
    expect(second).toMatchObject({ color: "slate", position: 1, paused: true, shuffle: false });
    await s.m.call("update_post_category", { categoryId: first.id, name: "BTS", color: "pink", shuffle: true });
    await s.m.call("update_post_category", { categoryId: second.id, paused: false, position: 0 });
    await s.m.call("update_post_category", { categoryId: first.id, position: 1 });

    const fromMcp = await listMcp(s);
    expect(await listWeb(s)).toEqual(fromMcp);
    expect(
      fromMcp.map(({ name, color, position, paused, shuffle }) => ({ name, color, position, paused, shuffle })),
    ).toEqual([
      { name: "Promotions", color: "slate", position: 0, paused: false, shuffle: false },
      { name: "BTS", color: "pink", position: 1, paused: false, shuffle: true },
    ]);

    const deleted = await s.m.call<{ deleted: boolean; category: Category }>("delete_post_category", {
      categoryId: second.id,
    });
    expect(deleted).toMatchObject({ deleted: true, category: { id: second.id, name: "Promotions" } });
    expect((await listWeb(s)).map((category) => category.id)).toEqual([first.id]);
  });

  it("moves overdue posts to slots in the timezone sent when a category resumes", async () => {
    const s = await setup("cat-resume");
    await s.w.put("/api/v1/posting-slots", { slots: [{ time: "09:00", weekdays: ALL_DAYS }] });
    const resume = async (body: Record<string, unknown>) => {
      const category = await webCategory(s, { name: `Paused ${JSON.stringify(body)}`, paused: true });
      const post = await prisma.post.create({
        data: {
          userId: s.id,
          message: "Overdue",
          status: "scheduled",
          scheduledFor: new Date(NOW.getTime() - 60_000),
          categoryId: category.id,
          accounts: { connect: { id: s.x } },
        },
      });
      await s.w.patch(`/api/v1/categories/${category.id}`, { paused: false, ...body });
      const { scheduledFor } = await prisma.post.findUniqueOrThrow({ where: { id: post.id } });
      await prisma.post.delete({ where: { id: post.id } });
      return scheduledFor?.toISOString();
    };
    // 09:00 in Sofia (UTC+2 before the March change) is 07:00 UTC.
    await expect(resume({ timeZone: "Europe/Sofia" })).resolves.toBe(at("2030-03-25", "07:00"));
    // Without a timezone and without a stored preference, slots stay in UTC.
    await expect(resume({})).resolves.toBe(at("2030-03-25", "09:00"));
  });

  it("rejects an unusable timezone and keeps the category paused", async () => {
    const s = await setup("cat-resume-zone");
    const category = await webCategory(s, { name: "Held", paused: true });
    await expect(
      s.w.patch(`/api/v1/categories/${category.id}`, { paused: false, timeZone: "Mars/Base" }),
    ).rejects.toThrow();
    expect((await listWeb(s))[0].paused).toBe(true);
  });

  it("rejects case-insensitive duplicate names on both clients", async () => {
    const s = await setup("cat-dupe");
    const launch = await webCategory(s, { name: "Launch" });
    const other = await webCategory(s, { name: "Other" });

    const webCreate = await s.w.request("POST", "/api/v1/categories", { name: "  launch " });
    expect(webCreate.status).toBe(409);
    const mcpCreate = await s.m.raw("create_post_category", { name: "LAUNCH" });
    expect(mcpCreate.isError).toBe(true);
    expect(errorText(mcpCreate)).toContain("A category with this name already exists.");

    const webRename = await s.w.request("PATCH", `/api/v1/categories/${other.id}`, { name: "LAUNCH" });
    expect(webRename.status).toBe(409);
    const mcpRename = await s.m.raw("update_post_category", { categoryId: other.id, name: "launch" });
    expect(mcpRename.isError).toBe(true);
    expect(errorText(mcpRename)).toContain("A category with this name already exists.");

    // Changing only the case of a category's own name is allowed on both.
    await s.w.patch(`/api/v1/categories/${launch.id}`, { name: "LAUNCH" });
    await s.m.call("update_post_category", { categoryId: launch.id, name: "launch" });
    expect((await listMcp(s)).map((category) => category.name)).toEqual(["launch", "Other"]);
    expect((await listWeb(s)).map((category) => category.name)).toEqual(["launch", "Other"]);
  });

  it("uncategorises posts and removes slots when a category is deleted on either client", async () => {
    const s = await setup("cat-delete");
    const viaWeb = await webCategory(s, { name: "Deleted on web" });
    const viaMcp = await webCategory(s, { name: "Deleted via MCP" });
    await s.w.put("/api/v1/posting-slots", { slots: [{ time: "09:00", weekdays: ALL_DAYS }] });
    const posts: Record<string, string> = {};
    for (const category of [viaWeb, viaMcp]) {
      await s.w.put("/api/v1/posting-slots", { categoryId: category.id, slots: [{ time: "10:00", weekdays: [1] }] });
      await s.m.call("update_posting_slots", {
        categoryId: category.id,
        accountId: s.x,
        slots: [{ time: "11:00", weekdays: [2] }],
      });
      posts[category.id] = (
        await webPost(s, {
          message: category.name,
          accountIds: [s.x],
          categoryId: category.id,
          postingMode: "schedule",
          scheduledFor: at("2030-03-29", "18:00"),
        })
      ).id;
    }

    await s.w.delete(`/api/v1/categories/${viaWeb.id}`);
    await s.m.call("delete_post_category", { categoryId: viaMcp.id });

    for (const category of [viaWeb, viaMcp]) {
      const postId = posts[category.id];
      const fromWeb = await s.w.get<{ post: { categoryId?: string | null; status: string } }>(
        `/api/v1/posts/${postId}`,
      );
      expect(fromWeb.post.status).toBe("scheduled");
      expect(fromWeb.post.categoryId ?? null).toBeNull();
      const fromMcp = await s.m.call<{ posts: { id: string; categoryId: string | null; category: unknown }[] }>(
        "inspect_posts",
        { postId },
      );
      expect(fromMcp.posts).toEqual([expect.objectContaining({ id: postId, categoryId: null, category: null })]);
    }
    const general = [{ accountId: null, categoryId: null, slots: [{ time: "09:00", weekdays: ALL_DAYS }] }];
    expect(await webScopes(s)).toEqual(general);
    expect(await mcpScopes(s)).toEqual(general);
    expect(await prisma.postingSlot.count({ where: { userId: s.id, categoryId: { not: null } } })).toBe(0);
  });
});

describe("timezone", () => {
  it("uses the saved publishing timezone on both clients when no timeZone is given", async () => {
    const s = await setup("tz-saved");
    await s.w.patch("/api/v1/publishing-preferences", { timeZone: "America/New_York" });
    await s.w.put("/api/v1/posting-slots", { slots: [{ time: "09:00", weekdays: ALL_DAYS }] });

    const { web: fromWeb, mcp: fromMcp } = await nextOnBoth(s, [s.x]);
    expect(fromMcp).toEqual(fromWeb);
    // 09:00 EDT (UTC-4).
    expect(fromWeb).toMatchObject({
      timeZone: "America/New_York",
      accounts: [{ scheduledFor: at("2030-03-25", "13:00") }],
    });

    const created = await s.m.call<{ post: { scheduledFor: string } }>("create_post", {
      message: "Default zone",
      accountIds: [s.li],
      postingMode: "next_slot",
    });
    expect(created.post.scheduledFor).toBe(at("2030-03-25", "13:00"));
    const createdOnWeb = await webPost(s, { message: "Default zone", accountIds: [s.x], postingMode: "next_slot" });
    expect(createdOnWeb.scheduledFor).toBe(at("2030-03-25", "13:00"));
  });

  it("keeps the saved timezone when an assistant suggests another, while the web editor may choose", async () => {
    const s = await setup("tz-explicit");
    await s.w.patch("/api/v1/publishing-preferences", { timeZone: "America/New_York" });
    await s.w.put("/api/v1/posting-slots", { slots: [{ time: "09:00", weekdays: ALL_DAYS }] });

    // The web editor sends the browser timezone.
    const { web: fromWeb, mcp: fromMcp } = await nextOnBoth(s, [s.x], { timeZone: "Asia/Tokyo" });
    // A model's timezone is a guess. Slots are wall-clock times in the user's saved timezone.
    expect(fromMcp).toMatchObject({
      timeZone: "America/New_York",
      accounts: [{ scheduledFor: at("2030-03-25", "13:00") }],
    });
    // 09:00 JST (UTC+9) on the 26th; the 25th's 09:00 JST is already past.
    expect(fromWeb).toMatchObject({ timeZone: "Asia/Tokyo", accounts: [{ scheduledFor: at("2030-03-26", "00:00") }] });
  });

  it("reads get_schedule slots in the saved publishing timezone, like the next free slot", async () => {
    const s = await setup("tz-schedule");
    await s.w.patch("/api/v1/publishing-preferences", { timeZone: "America/New_York" });
    await s.w.put("/api/v1/posting-slots", { slots: [{ time: "09:00", weekdays: ALL_DAYS }] });
    type Schedule = { timeZone: string; days: { date: string; entries: { kind: string; at: string }[] }[] };
    const openSlots = (schedule: Schedule) =>
      schedule.days.find((day) => day.date === "2030-03-25")!.entries.filter((entry) => entry.kind === "slot");

    const implicit = await s.m.call<Schedule>("get_schedule", { view: "day", date: "2030-03-25" });
    expect(implicit.timeZone).toBe("America/New_York");
    expect(openSlots(implicit).map((entry) => entry.at)).toEqual([at("2030-03-25", "13:00")]);

    // Another display timezone changes the labels, not the moment of the slot.
    const explicit = await s.m.call<Schedule>("get_schedule", {
      view: "day",
      date: "2030-03-25",
      timeZone: "Europe/Berlin",
    });
    expect(explicit.timeZone).toBe("Europe/Berlin");
    const { mcp: next } = await nextOnBoth(s, [s.x]);
    expect(openSlots(explicit).map((entry) => entry.at)).toEqual([next.accounts[0].scheduledFor]);
  });

  it("skips a slot inside the spring-forward gap identically on both clients", async () => {
    jest.setSystemTime(new Date("2030-03-30T06:00:00.000Z")); // Saturday before Berlin's DST change
    const s = await setup("tz-dst");
    await s.w.patch("/api/v1/publishing-preferences", { timeZone: "Europe/Berlin" });
    await s.w.put("/api/v1/posting-slots", {
      slots: [
        { time: "02:30", weekdays: ALL_DAYS },
        { time: "20:00", weekdays: [0] },
      ],
    });

    const { web: fromWeb, mcp: fromMcp } = await nextOnBoth(s, [s.x]);
    expect(fromMcp).toEqual(fromWeb);
    // Sunday 02:30 does not exist in Berlin, so Sunday 20:00 CEST is next.
    expect(fromWeb.accounts[0].scheduledFor).toBe(at("2030-03-31", "18:00"));
    await webPost(s, { message: "Sunday", accountIds: [s.x], postingMode: "next_slot" });
    const after = await nextOnBoth(s, [s.x]);
    expect(after.mcp).toEqual(after.web);
    // Monday 02:30 CEST (UTC+2).
    expect(after.web.accounts[0].scheduledFor).toBe(at("2030-04-01", "00:30"));
  });

  it("does not list an open slot inside the spring-forward gap in get_schedule", async () => {
    jest.setSystemTime(new Date("2030-03-30T06:00:00.000Z"));
    const s = await setup("tz-dst-schedule");
    await s.w.put("/api/v1/posting-slots", { slots: [{ time: "02:30", weekdays: ALL_DAYS }] });
    const schedule = await s.m.call<{ days: { date: string; entries: { kind: string; localTime: string }[] }[] }>(
      "get_schedule",
      { view: "day", date: "2030-03-31", timeZone: "Europe/Berlin" },
    );
    const sunday = schedule.days.find((day) => day.date === "2030-03-31")!;
    expect(sunday.entries.filter((entry) => entry.kind === "slot")).toEqual([]);
  });
});

describe("editor slot picker", () => {
  type Picker = { hasConfiguredSlots: boolean; slots: { date: string; booked: boolean }[] };
  const picker = async (s: Setup) =>
    s.m.call<Picker>("read_post_editor_options", { operation: { kind: "schedule", timeZone: "UTC" } });

  it("marks a slot booked when a staggered post occupies it for any account", async () => {
    const s = await setup("picker-staggered", ["BIGBANG", "PLUGIN_EXTENSIONS"]);
    await s.w.put("/api/v1/posting-slots", { slots: [{ time: "09:00", weekdays: ALL_DAYS }] });
    await webPost(s, {
      message: "Staggered",
      accountIds: [s.x, s.li],
      postingMode: "schedule",
      accountSchedules: [
        { accountId: s.x, scheduledFor: at("2030-03-25", "09:00") },
        { accountId: s.li, scheduledFor: at("2030-03-26", "09:00") },
      ],
    });
    // get_next_posting_slots treats both minutes as taken.
    const { mcp: next } = await nextOnBoth(s, [s.x, s.li]);
    expect(timeOf(next.accounts, s.x)).toBe(at("2030-03-26", "09:00"));
    expect(timeOf(next.accounts, s.li)).toBe(at("2030-03-25", "09:00"));

    const { slots } = await picker(s);
    expect(slots.slice(0, 3)).toEqual([
      { date: at("2030-03-25", "09:00"), booked: true },
      { date: at("2030-03-26", "09:00"), booked: true },
      { date: at("2030-03-27", "09:00"), booked: false },
    ]);
  });

  // CURRENT BEHAVIOR (decision pending): should the editor picker offer account-specific slots, as get_next_posting_slots does?
  it("offers only the Personal general slots, ignoring account-specific slots", async () => {
    const s = await setup("picker-account", ["BIGBANG", "PLUGIN_EXTENSIONS"]);
    await s.m.call("update_posting_slots", { accountId: s.x, slots: [{ time: "10:00", weekdays: ALL_DAYS }] });

    const { mcp: next } = await nextOnBoth(s, [s.x]);
    expect(next.accounts[0]).toMatchObject({ scheduledFor: at("2030-03-25", "10:00"), source: "account" });
    expect(await picker(s)).toEqual({ hasConfiguredSlots: false, slots: [] });
  });
});

describe("gating", () => {
  it("hides the scheduling tools without BIGBANG and lists them once it is granted", async () => {
    const s = await setup("gate-tools", []);
    const names = (await s.m.listTools()).map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining(["create_post", "get_schedule"]));
    expect(names.filter((name) => SCHEDULING_TOOLS.includes(name))).toEqual([]);
    // harness `raw` asserts a JSON-RPC result, so call the route directly for the protocol error.
    const response = await mcpRoute(modernRequest("tools/call", { name: "get_posting_slots", arguments: {} }, s.token));
    expect((await response.json()).error).toMatchObject({ message: "Tool get_posting_slots not found" });

    await setFeatures(s.id, ["BIGBANG"]);
    expect((await s.m.listTools()).map((tool) => tool.name)).toEqual(expect.arrayContaining(SCHEDULING_TOOLS));
  });

  it("rejects advanced scheduling on the REST routes without BIGBANG but keeps general slots shared with MCP", async () => {
    const s = await setup("gate-rest", []);
    const saved = await s.w.put("/api/v1/posting-slots", { slots: [{ time: "09:00", weekdays: ALL_DAYS }] });
    expect(saved).toEqual({ slots: [{ time: "09:00", weekdays: ALL_DAYS }] });
    expect(await s.w.get("/api/v1/posting-slots")).toEqual({ slots: [{ time: "09:00", weekdays: ALL_DAYS }] });

    const denied = [
      await s.w.request("PUT", "/api/v1/posting-slots", { accountId: s.x, slots: [] }),
      await s.w.request("PATCH", "/api/v1/posting-slots", { changes: [{ slots: [] }] }),
      await s.w.request("GET", `/api/v1/posting-slots/next?accountIds=${s.x}`),
      await s.w.request("GET", "/api/v1/categories"),
      await s.w.request("POST", "/api/v1/categories", { name: "Nope" }),
      await s.w.request("PATCH", "/api/v1/categories/ps-missing", { name: "Nope" }),
      await s.w.request("DELETE", "/api/v1/categories/ps-missing"),
      await s.w.request("POST", "/api/v1/posts", { message: "No", accountIds: [s.x], postingMode: "next_slot" }),
    ];
    expect(denied.map((response) => response.status)).toEqual(Array.from({ length: denied.length }, () => 403));

    const mcpNextSlot = await s.m.raw("create_post", { message: "No", accountIds: [s.x], postingMode: "next_slot" });
    expect(mcpNextSlot.isError).toBe(true);
    expect(await prisma.post.count({ where: { userId: s.id } })).toBe(0);

    // General slots saved on the web are the open slots MCP shows.
    const schedule = await s.m.call<{ days: { date: string; entries: { kind: string; at: string }[] }[] }>(
      "get_schedule",
      { view: "day", date: "2030-03-25" },
    );
    const day = schedule.days.find((entry) => entry.date === "2030-03-25")!;
    expect(day.entries.filter((entry) => entry.kind === "slot").map((entry) => entry.at)).toEqual([
      at("2030-03-25", "09:00"),
    ]);
  });
});
