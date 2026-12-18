import {
  getScopedPostingSlots,
  getUserPostingSlots,
  groupSlotRows,
  listPostingSlotScopes,
  MAX_WORKSPACE_SLOT_ROWS,
  normalizePostingSlots,
  normalizeSlotPlatform,
  postingSlotsRequestSchema,
  replaceScopedPostingSlots,
  resolveEffectiveSlots,
  scopedPostingSlotsRequestSchema,
  updateUserPostingSlots,
} from "@/lib/posting-slots/settings";
import { prisma } from "@/lib/prisma";
import { ForbiddenError, NotFoundError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";

jest.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: jest.fn(),
    postingSlot: { findMany: jest.fn(), deleteMany: jest.fn(), createMany: jest.fn(), count: jest.fn() },
    postCategory: { findFirst: jest.fn() },
  },
}));
jest.mock("@/lib/workspaces/connections", () => ({ workspaceConnections: jest.fn() }));

const slotMock = jest.mocked(prisma.postingSlot);

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(prisma.$transaction).mockResolvedValue([] as never);
  slotMock.count.mockResolvedValue(0);
});

describe("normalizePostingSlots", () => {
  it("merges duplicate times, dedupes weekdays, and sorts everything", () => {
    const normalized = normalizePostingSlots([
      { time: "17:00", weekdays: [5, 1, 1] },
      { time: "09:00", weekdays: [2] },
      { time: "17:00", weekdays: [3, 5] },
    ]);

    expect(normalized).toEqual([
      { time: "09:00", weekdays: [2] },
      { time: "17:00", weekdays: [1, 3, 5] },
    ]);
  });

  it("keeps slots with no enabled weekdays", () => {
    expect(normalizePostingSlots([{ time: "12:00", weekdays: [] }])).toEqual([{ time: "12:00", weekdays: [] }]);
  });
});

describe("postingSlotsRequestSchema", () => {
  it("accepts a valid slot list", () => {
    const parsed = postingSlotsRequestSchema.parse({
      slots: [{ time: "05:30", weekdays: [0, 6] }],
    });

    expect(parsed.slots).toEqual([{ time: "05:30", weekdays: [0, 6] }]);
  });

  it("rejects malformed times and out-of-range weekdays", () => {
    expect(() => postingSlotsRequestSchema.parse({ slots: [{ time: "24:00", weekdays: [1] }] })).toThrow();
    expect(() => postingSlotsRequestSchema.parse({ slots: [{ time: "9:00", weekdays: [1] }] })).toThrow();
    expect(() => postingSlotsRequestSchema.parse({ slots: [{ time: "09:00", weekdays: [7] }] })).toThrow();
  });
});

describe("scopedPostingSlotsRequestSchema", () => {
  it("accepts the legacy body and optional scope fields", () => {
    expect(scopedPostingSlotsRequestSchema.parse({ slots: [] })).toEqual({ slots: [] });
    expect(scopedPostingSlotsRequestSchema.parse({ slots: [], platform: "bluesky", categoryId: null })).toMatchObject({
      platform: "bluesky",
      categoryId: null,
    });
  });
});

describe("normalizeSlotPlatform", () => {
  it("canonicalizes legacy ids and rejects unknown platforms", () => {
    expect(normalizeSlotPlatform(undefined)).toBeNull();
    expect(normalizeSlotPlatform("twitter")).toBe("x");
    expect(normalizeSlotPlatform("Bluesky")).toBe("bluesky");
    expect(() => normalizeSlotPlatform("myspace")).toThrow("Unknown platform");
  });
});

describe("resolveEffectiveSlots", () => {
  const scope = (time: string, platform: string | null, categoryId: string | null, weekdays = [1]) => ({
    platform,
    categoryId,
    slots: [{ time, weekdays }],
  });
  const scopes = [
    scope("09:00", null, null),
    scope("10:00", "bluesky", null),
    scope("11:00", null, "c1"),
    scope("12:00", "bluesky", "c1"),
  ];

  it("prefers category+platform, then category, then platform, then general", () => {
    expect(resolveEffectiveSlots(scopes, "c1", "bluesky")).toMatchObject({ source: "category_platform" });
    expect(resolveEffectiveSlots(scopes, "c1", "x")).toMatchObject({ source: "category" });
    expect(resolveEffectiveSlots(scopes, null, "bluesky")).toMatchObject({ source: "platform" });
    expect(resolveEffectiveSlots(scopes, "c2", "x")).toMatchObject({ source: "general" });
    expect(resolveEffectiveSlots(scopes, null, null)).toMatchObject({ source: "general" });
  });

  it("treats a scope with no rows or no enabled weekday as inheriting", () => {
    expect(
      resolveEffectiveSlots([scope("12:00", "bluesky", "c1", []), scope("09:00", null, null)], "c1", "bluesky"),
    ).toMatchObject({
      source: "general",
    });
  });

  it("returns null when nothing is configured and normalizes legacy platform ids", () => {
    expect(resolveEffectiveSlots([], "c1", "x")).toBeNull();
    expect(resolveEffectiveSlots([scope("10:00", "x", null)], null, "twitter")).toMatchObject({ source: "platform" });
  });
});

describe("groupSlotRows", () => {
  it("groups rows into normalized scopes, general first", () => {
    const grouped = groupSlotRows([
      { time: "10:00", weekdays: [2], platform: "bluesky", categoryId: null },
      { time: "09:00", weekdays: [3, 1], platform: null, categoryId: null },
      { time: "09:00", weekdays: [2], platform: null, categoryId: null },
      { time: "08:00", weekdays: [1], platform: null, categoryId: "c1" },
    ]);
    expect(grouped).toEqual([
      { platform: null, categoryId: null, slots: [{ time: "09:00", weekdays: [1, 2, 3] }] },
      { platform: "bluesky", categoryId: null, slots: [{ time: "10:00", weekdays: [2] }] },
      { platform: null, categoryId: "c1", slots: [{ time: "08:00", weekdays: [1] }] },
    ]);
  });
});

describe("legacy Personal helpers", () => {
  it("reads only the Personal general scope", async () => {
    slotMock.findMany.mockResolvedValue([{ time: "09:00", weekdays: [1] }] as never);
    expect(await getUserPostingSlots("u1")).toEqual([{ time: "09:00", weekdays: [1] }]);
    expect(slotMock.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: "u1", workspaceId: null, platform: null, categoryId: null } }),
    );
  });

  it("replaces only the general scope and never deletes overrides", async () => {
    await updateUserPostingSlots("u1", [{ time: "09:00", weekdays: [1] }]);
    expect(slotMock.deleteMany).toHaveBeenCalledWith({
      where: { userId: "u1", workspaceId: null, platform: null, categoryId: null },
    });
    expect(slotMock.createMany).toHaveBeenCalledWith({ data: [{ userId: "u1", time: "09:00", weekdays: [1] }] });
  });
});

describe("replaceScopedPostingSlots", () => {
  it("replaces exactly the requested Personal platform scope", async () => {
    const saved = await replaceScopedPostingSlots("u1", {
      platform: "twitter",
      slots: [{ time: "10:00", weekdays: [2, 1] }],
    });
    expect(saved).toEqual([{ time: "10:00", weekdays: [1, 2] }]);
    expect(slotMock.deleteMany).toHaveBeenCalledWith({
      where: { userId: "u1", workspaceId: null, platform: "x", categoryId: null },
    });
    expect(slotMock.createMany).toHaveBeenCalledWith({
      data: [{ userId: "u1", workspaceId: null, platform: "x", categoryId: null, time: "10:00", weekdays: [1, 2] }],
    });
    expect(workspaceConnections).not.toHaveBeenCalled();
  });

  it("requires the category to live in the same workspace", async () => {
    jest.mocked(prisma.postCategory.findFirst).mockResolvedValue(null);
    await expect(replaceScopedPostingSlots("u1", { categoryId: "other", slots: [] })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(prisma.postCategory.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "other", userId: "u1", workspaceId: null } }),
    );
    expect(slotMock.deleteMany).not.toHaveBeenCalled();
  });

  it("writes team workspace slots as the owner after an Admin check, scoped by workspace", async () => {
    jest.mocked(workspaceConnections).mockResolvedValue({ userId: "owner", workspaceId: "w1" } as never);
    await replaceScopedPostingSlots("admin", { workspaceId: "w1", slots: [{ time: "09:00", weekdays: [1] }] });
    expect(workspaceConnections).toHaveBeenCalledWith("admin", "w1", "connect");
    expect(slotMock.deleteMany).toHaveBeenCalledWith({
      where: { workspaceId: "w1", platform: null, categoryId: null },
    });
    expect(slotMock.createMany).toHaveBeenCalledWith({
      data: [{ userId: "owner", workspaceId: "w1", platform: null, categoryId: null, time: "09:00", weekdays: [1] }],
    });
  });

  it("does not write when the workspace role is not Admin", async () => {
    jest.mocked(workspaceConnections).mockRejectedValue(new ForbiddenError());
    await expect(replaceScopedPostingSlots("editor", { workspaceId: "w1", slots: [] })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(slotMock.deleteMany).not.toHaveBeenCalled();
  });

  describe("workspace row cap", () => {
    // 59 rows in the workspace: 58 in other scopes (general rows included) and 1 in the scope being replaced.
    function mockCounts(workspaceRows: number, scopeRows: number) {
      slotMock.count.mockImplementation((async ({ where }: { where: Record<string, unknown> }) =>
        "platform" in where ? scopeRows : workspaceRows) as never);
    }

    it("counts general rows toward the cap when replacing a platform scope", async () => {
      mockCounts(MAX_WORKSPACE_SLOT_ROWS - 1, 0);
      await expect(
        replaceScopedPostingSlots("u1", {
          platform: "bluesky",
          slots: [
            { time: "09:00", weekdays: [1] },
            { time: "10:00", weekdays: [1] },
          ],
        }),
      ).rejects.toMatchObject({ statusCode: 400 });
      // No NOT filter: it would exclude rows with a NULL platform or category.
      expect(slotMock.count).toHaveBeenCalledWith({ where: { userId: "u1", workspaceId: null } });
      expect(slotMock.count).toHaveBeenCalledWith({
        where: { userId: "u1", workspaceId: null, platform: "bluesky", categoryId: null },
      });
      expect(JSON.stringify(slotMock.count.mock.calls)).not.toContain("NOT");
    });

    it("does not count the replaced scope itself", async () => {
      mockCounts(MAX_WORKSPACE_SLOT_ROWS, 2);
      await expect(
        replaceScopedPostingSlots("u1", {
          platform: "bluesky",
          slots: [
            { time: "09:00", weekdays: [1] },
            { time: "10:00", weekdays: [1] },
          ],
        }),
      ).resolves.toHaveLength(2);
    });
  });
});

describe("scoped reads", () => {
  it("lets a member read a team workspace and lists non-empty scopes", async () => {
    jest.mocked(workspaceConnections).mockResolvedValue({ userId: "owner", workspaceId: "w1" } as never);
    slotMock.findMany.mockResolvedValue([
      { time: "09:00", weekdays: [1], platform: null, categoryId: null },
      { time: "10:00", weekdays: [2], platform: "x", categoryId: null },
    ] as never);
    const scopes = await listPostingSlotScopes("member", "w1");
    expect(workspaceConnections).toHaveBeenCalledWith("member", "w1", false);
    expect(scopes.map((scope) => scope.platform)).toEqual([null, "x"]);
    expect(slotMock.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { workspaceId: "w1" } }));
  });

  it("reads one scope", async () => {
    slotMock.findMany.mockResolvedValue([{ time: "10:00", weekdays: [2] }] as never);
    expect(await getScopedPostingSlots("u1", { platform: "bluesky", categoryId: "c1" })).toEqual([
      { time: "10:00", weekdays: [2] },
    ]);
    expect(slotMock.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: "u1", workspaceId: null, platform: "bluesky", categoryId: "c1" } }),
    );
  });
});
