import {
  computeNextSlotTimes,
  expandSlotOccurrences,
  resolveAssistantSlotTimeZone,
} from "@/lib/posting-slots/next-slot";
import { prisma } from "@/lib/prisma";
import { ValidationError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";

jest.mock("@/lib/prisma", () => ({
  prisma: {
    postingSlot: { findMany: jest.fn() },
    connectedAccount: { findMany: jest.fn() },
    post: { findMany: jest.fn() },
    postCategory: { findUnique: jest.fn() },
    userPublishingPreferences: { findUnique: jest.fn() },
  },
}));
jest.mock("@/lib/workspaces/connections", () => ({ workspaceConnections: jest.fn() }));

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const slotRow = (
  time: string,
  scope: { accountId?: string; categoryId?: string } = {},
  weekdays: number[] = ALL_DAYS,
) => ({ time, weekdays, accountId: scope.accountId ?? null, categoryId: scope.categoryId ?? null });

// Monday 2026-06-01 10:00 UTC.
const now = new Date("2026-06-01T10:00:00Z");

function setup({
  slots = [] as ReturnType<typeof slotRow>[],
  accounts = [{ id: "x1", platform: "twitter" }] as { id: string; platform: string }[],
  posts = [] as unknown[],
} = {}) {
  jest.mocked(prisma.postingSlot.findMany).mockResolvedValue(slots as never);
  jest.mocked(prisma.connectedAccount.findMany).mockResolvedValue(accounts as never);
  jest.mocked(prisma.post.findMany).mockResolvedValue(posts as never);
  jest.mocked(prisma.userPublishingPreferences.findUnique).mockResolvedValue(null);
}

const compute = (overrides: Partial<Parameters<typeof computeNextSlotTimes>[0]> = {}) =>
  computeNextSlotTimes({ userId: "u1", accountIds: ["x1"], timeZone: "UTC", now, ...overrides });

beforeEach(() => jest.resetAllMocks());

describe("computeNextSlotTimes", () => {
  it("uses the general slots and gives free accounts the same next time", async () => {
    setup({
      slots: [slotRow("09:00")],
      accounts: [
        { id: "x1", platform: "twitter" },
        { id: "x2", platform: "x" },
        { id: "b1", platform: "bluesky" },
      ],
    });
    const result = await compute({ accountIds: ["x1", "x2", "b1"] });
    expect(result.map(({ accountId, platform, source }) => [accountId, platform, source])).toEqual([
      ["x1", "x", "general"],
      ["x2", "x", "general"],
      ["b1", "bluesky", "general"],
    ]);
    expect(new Set(result.map((entry) => entry.scheduledFor.toISOString()))).toEqual(
      new Set(["2026-06-02T09:00:00.000Z"]),
    );
  });

  it("never offers a quote at or before its scheduled source", async () => {
    setup({ slots: [slotRow("11:00"), slotRow("12:00"), slotRow("13:00")] });
    const [later] = await compute({ after: new Date("2027-01-02T12:00:00Z") });
    expect(later.scheduledFor.toISOString()).toBe("2027-01-02T13:00:00.000Z");
  });
  it("starts strictly after now plus one minute", async () => {
    setup({ slots: [slotRow("10:01")] });
    const [later] = await compute();
    expect(later.scheduledFor.toISOString()).toBe("2026-06-02T10:01:00.000Z");
    setup({ slots: [slotRow("10:02")] });
    const [sooner] = await compute();
    expect(sooner.scheduledFor.toISOString()).toBe("2026-06-01T10:02:00.000Z");
  });

  it("resolves category+account, category, account, then general", async () => {
    const accounts = [{ id: "b1", platform: "bluesky" }];
    const slots = [
      slotRow("09:00"),
      slotRow("11:00", { accountId: "b1" }),
      slotRow("13:00", { categoryId: "c1" }),
      slotRow("15:00", { categoryId: "c1", accountId: "b1" }),
    ];
    jest.mocked(prisma.postCategory.findUnique).mockResolvedValue({
      id: "c1",
      name: "News",
      color: "red",
      position: 0,
      userId: "u1",
      workspaceId: null,
    } as never);

    setup({ slots, accounts });
    const sourceFor = async (categoryId: string | null) => {
      const [first] = await compute({ accountIds: ["b1"], categoryId });
      return [first.source, first.scheduledFor.toISOString()];
    };
    expect(await sourceFor("c1")).toEqual(["category_account", "2026-06-01T15:00:00.000Z"]);
    expect(await sourceFor(null)).toEqual(["account", "2026-06-01T11:00:00.000Z"]);

    setup({ slots: slots.filter((slot) => !(slot.categoryId && slot.accountId)), accounts });
    expect(await sourceFor("c1")).toEqual(["category", "2026-06-01T13:00:00.000Z"]);

    setup({ slots: slots.filter((slot) => !slot.categoryId), accounts });
    expect(await sourceFor("c1")).toEqual(["account", "2026-06-01T11:00:00.000Z"]);

    setup({ slots: [slotRow("09:00")], accounts });
    expect(await sourceFor("c1")).toEqual(["general", "2026-06-02T09:00:00.000Z"]);
  });

  it("picks one shared free time for a team post and respects account overrides", async () => {
    jest.mocked(workspaceConnections).mockResolvedValue({ userId: "owner" } as never);
    setup({
      slots: [
        slotRow("11:00"),
        slotRow("12:00"),
        slotRow("13:00"),
        slotRow("12:00", { accountId: "b1" }),
        slotRow("13:00", { accountId: "b1" }),
      ],
      accounts: [
        { id: "x1", platform: "x" },
        { id: "b1", platform: "bluesky" },
      ],
      posts: [{ scheduledFor: new Date("2026-06-01T12:00:00Z"), accounts: [{ id: "x1" }], accountSchedules: [] }],
    });
    const result = await compute({ workspaceId: "ws1", accountIds: ["x1", "b1"], sharedTime: true });
    expect(result.map((r) => r.scheduledFor.toISOString())).toEqual([
      "2026-06-01T13:00:00.000Z",
      "2026-06-01T13:00:00.000Z",
    ]);
  });

  it("does not substitute an individual slot when team times do not overlap", async () => {
    setup({
      slots: [slotRow("11:00"), slotRow("12:00", { accountId: "b1" })],
      accounts: [
        { id: "x1", platform: "x" },
        { id: "b1", platform: "bluesky" },
      ],
    });
    expect(await compute({ accountIds: ["x1", "b1"], sharedTime: true })).toEqual([]);
  });

  it("lets accounts resolve to different times", async () => {
    setup({
      slots: [slotRow("09:00"), slotRow("14:00", { accountId: "b1" })],
      accounts: [
        { id: "x1", platform: "x" },
        { id: "b1", platform: "bluesky" },
      ],
    });
    const result = await compute({ accountIds: ["x1", "b1"] });
    expect(result.map((entry) => entry.scheduledFor.toISOString())).toEqual([
      "2026-06-02T09:00:00.000Z",
      "2026-06-01T14:00:00.000Z",
    ]);
  });

  it("skips minutes occupied by the selected accounts only, including staggered rows", async () => {
    setup({
      slots: [slotRow("09:00")],
      accounts: [
        { id: "x1", platform: "x" },
        { id: "b1", platform: "bluesky" },
      ],
      posts: [
        // Plain post: x1 publishes Tue 09:00.
        {
          scheduledFor: new Date("2026-06-02T09:00:00Z"),
          accounts: [{ id: "x1" }],
          accountSchedules: [],
        },
        // Staggered post: b1 Wed 09:00 (row wins over scheduledFor), x1 Thu 09:00.
        {
          scheduledFor: new Date("2026-06-03T09:00:00Z"),
          accounts: [{ id: "b1" }, { id: "x1" }],
          accountSchedules: [
            { accountId: "b1", scheduledFor: new Date("2026-06-03T09:00:00Z") },
            { accountId: "x1", scheduledFor: new Date("2026-06-04T09:00:00Z") },
          ],
        },
        // Another X account's post does not block x1.
        {
          scheduledFor: new Date("2026-06-03T09:00:00Z"),
          accounts: [{ id: "x-other" }],
          accountSchedules: [],
        },
      ],
    });
    const result = await compute({ accountIds: ["x1", "b1"] });
    expect(result.map((entry) => [entry.platform, entry.scheduledFor.toISOString()])).toEqual([
      ["x", "2026-06-03T09:00:00.000Z"],
      ["bluesky", "2026-06-02T09:00:00.000Z"],
    ]);
  });

  it("does not make one account wait because another account on the same platform is busy", async () => {
    setup({
      slots: [slotRow("09:00")],
      accounts: [
        { id: "x1", platform: "x" },
        { id: "x2", platform: "x" },
      ],
      posts: [
        { scheduledFor: new Date("2026-06-02T09:00:00Z"), accounts: [{ id: "x1" }], accountSchedules: [] },
        { scheduledFor: new Date("2026-06-03T09:00:00Z"), accounts: [{ id: "x2" }], accountSchedules: [] },
      ],
    });
    const result = await compute({ accountIds: ["x1", "x2"] });
    expect(result.map((entry) => entry.scheduledFor.toISOString())).toEqual([
      "2026-06-03T09:00:00.000Z",
      "2026-06-02T09:00:00.000Z",
    ]);
  });

  it("picks a random slot inside the shuffle window when the category shuffles", async () => {
    setup({ slots: [slotRow("09:00")] });
    jest.mocked(prisma.postCategory.findUnique).mockResolvedValue({
      id: "c1",
      userId: "u1",
      workspaceId: null,
      shuffle: true,
    } as never);
    const [shuffled] = await compute({ categoryId: "c1", random: () => 0.99 });
    const [soonest] = await compute({ categoryId: "c1", shuffle: false, random: () => 0.99 });
    expect(soonest.scheduledFor.toISOString()).toBe("2026-06-02T09:00:00.000Z");
    expect(shuffled.scheduledFor.getTime()).toBeGreaterThan(soonest.scheduledFor.getTime());
  });

  it("compares occupancy at local-minute precision in the target zone", async () => {
    setup({
      slots: [slotRow("11:00")],
      posts: [
        {
          // 09:00 UTC is 11:00 in Berlin during summer time.
          scheduledFor: new Date("2026-06-02T09:00:00Z"),
          accounts: [{ id: "x1" }],
          accountSchedules: [],
        },
      ],
    });
    const [first] = await compute({ timeZone: "Europe/Berlin" });
    expect(first.scheduledFor.toISOString()).toBe("2026-06-02T09:00:00.000Z".replace("06-02", "06-03"));
  });

  it("passes excludePostId and the scheduled/pending filter to the occupancy query", async () => {
    setup({ slots: [slotRow("09:00")] });
    await compute({ excludePostId: "post-9" });
    const where = jest.mocked(prisma.post.findMany).mock.calls[0][0]!.where!;
    expect(where).toMatchObject({
      userId: "u1",
      status: { in: ["scheduled", "pending"] },
      id: { not: "post-9" },
    });
    expect(where.OR).toHaveLength(2);
  });

  it("throws a ValidationError naming the account when it has no slot", async () => {
    setup({ slots: [slotRow("09:00", { accountId: "b1" })], accounts: [{ id: "x1", platform: "twitter" }] });
    const error = await compute().catch((error_) => error_);
    expect(error).toBeInstanceOf(ValidationError);
    expect(error.statusCode).toBe(400);
    expect(error.message).toContain("X (Twitter)");
  });

  it("does not use slots that have no enabled weekday", async () => {
    setup({ slots: [slotRow("09:00", {}, [])] });
    await expect(compute()).rejects.toBeInstanceOf(ValidationError);
  });

  it("rejects unknown accounts and empty selections", async () => {
    setup({ slots: [slotRow("09:00")], accounts: [] });
    await expect(compute()).rejects.toMatchObject({ statusCode: 404 });
    await expect(compute({ accountIds: [] })).rejects.toMatchObject({ statusCode: 400 });
  });

  it("falls back from the explicit zone to the saved preference, then UTC", async () => {
    setup({ slots: [slotRow("09:00")] });
    jest.mocked(prisma.userPublishingPreferences.findUnique).mockResolvedValue({ timeZone: "Europe/Berlin" } as never);
    const [saved] = await computeNextSlotTimes({ userId: "u1", accountIds: ["x1"], now });
    expect(saved.scheduledFor.toISOString()).toBe("2026-06-02T07:00:00.000Z");
    jest.mocked(prisma.userPublishingPreferences.findUnique).mockResolvedValue(null);
    const [fallback] = await computeNextSlotTimes({ userId: "u1", accountIds: ["x1"], now });
    expect(fallback.scheduledFor.toISOString()).toBe("2026-06-02T09:00:00.000Z");
    await expect(compute({ timeZone: "Mars/Base" })).rejects.toMatchObject({ statusCode: 400 });
  });

  it("reads team workspace slots and accounts by workspace after a membership check", async () => {
    jest.mocked(workspaceConnections).mockResolvedValue({ userId: "owner", workspaceId: "w1" } as never);
    setup({ slots: [slotRow("09:00")] });
    await compute({ workspaceId: "w1" });
    expect(workspaceConnections).toHaveBeenCalledWith("u1", "w1", false);
    expect(prisma.postingSlot.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { workspaceId: "w1" } }));
    expect(prisma.connectedAccount.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ["x1"] }, workspaceId: "w1" } }),
    );
  });
});

describe("expandSlotOccurrences DST handling in Europe/Berlin", () => {
  const berlin = "Europe/Berlin";

  it("keeps the local wall-clock time across the last Sunday of March", () => {
    // Saturday 2026-03-28 12:00 UTC; daily 09:00 slot.
    const occurrences = expandSlotOccurrences(
      [{ time: "09:00", weekdays: ALL_DAYS }],
      berlin,
      new Date("2026-03-28T12:00:00Z"),
      3,
    ).map((date) => date.toISOString());
    expect(occurrences).toEqual(["2026-03-29T07:00:00.000Z", "2026-03-30T07:00:00.000Z", "2026-03-31T07:00:00.000Z"]);
  });

  it("skips a wall-clock time that does not exist on the spring-forward day", () => {
    const occurrences = expandSlotOccurrences(
      [{ time: "02:30", weekdays: [0] }],
      berlin,
      new Date("2026-03-22T12:00:00Z"),
      30,
    ).map((date) => date.toISOString());
    // Sunday 2026-03-29 02:30 never happens; the next Sunday is already CEST.
    expect(occurrences.slice(0, 3)).toEqual([
      "2026-04-05T00:30:00.000Z",
      "2026-04-12T00:30:00.000Z",
      "2026-04-19T00:30:00.000Z",
    ]);
  });

  it("uses the zone's weekday, not UTC's", () => {
    // Monday-only 00:30 slot: Sunday 23:30 UTC is already Monday in Berlin.
    const occurrences = expandSlotOccurrences(
      [{ time: "00:30", weekdays: [1] }],
      berlin,
      new Date("2026-06-06T12:00:00Z"),
      10,
    ).map((date) => date.toISOString());
    expect(occurrences[0]).toBe("2026-06-07T22:30:00.000Z");
  });
});

describe("resolveAssistantSlotTimeZone", () => {
  const saved = (timeZone: string | null) =>
    jest
      .mocked(prisma.userPublishingPreferences.findUnique)
      .mockResolvedValue({ timeZone, defaultAccountIds: [] } as never);

  it("uses the saved timezone over a model's guess", async () => {
    saved("Europe/Berlin");
    await expect(resolveAssistantSlotTimeZone("u1", "UTC")).resolves.toBe("Europe/Berlin");
  });

  it("uses the suggestion only while nothing is saved, and rejects an unknown one", async () => {
    saved(null);
    await expect(resolveAssistantSlotTimeZone("u1", "Asia/Tokyo")).resolves.toBe("Asia/Tokyo");
    await expect(resolveAssistantSlotTimeZone("u1")).resolves.toBe("UTC");
    await expect(resolveAssistantSlotTimeZone("u1", "Mars/Base")).rejects.toThrow("valid IANA timezone");
  });
});
