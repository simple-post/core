jest.mock("@/lib/youtube/api-access", () => ({
  ...jest.requireActual("@/lib/youtube/api-access"),
  youtubePostIds: jest.fn(async () => new Set()),
  assertSupportedAccounts: jest.fn(),
  assertSupportedPost: jest.fn(),
}));
import { PostsModel } from "@/lib/db";
import { getSchedule, showScheduleOutputSchema, showScheduleSchema } from "@/lib/mcp/tools/schedule";
import { loadTeamCalendar } from "@/lib/mcp/tools/schedule-workspaces";
import { getUserPostingSlots, loadWorkspaceSlotScopes } from "@/lib/posting-slots/settings";
import { prisma } from "@/lib/prisma";
import { requireBigBangScheduling } from "@/lib/scheduling/access";
import { resolveSchedulingWorkspace } from "@/lib/scheduling/workspace-scope";
import { ForbiddenError } from "@/lib/utils/errors";
import { youtubePostIds } from "@/lib/youtube/api-access";

jest.mock("@/lib/prisma", () => ({
  prisma: {
    threadsScheduleMarker: { findMany: jest.fn().mockResolvedValue([]) },
    connectedAccount: { count: jest.fn(), findMany: jest.fn() },
    userPublishingPreferences: { findUnique: jest.fn() },
  },
}));
jest.mock("@/lib/db", () => ({ PostsModel: jest.fn() }));
jest.mock("@/lib/posting-slots/settings", () => ({
  ...jest.requireActual("@/lib/posting-slots/settings"),
  getUserPostingSlots: jest.fn(),
  loadWorkspaceSlotScopes: jest.fn(),
}));
jest.mock("@/lib/scheduling/access", () => ({ requireBigBangScheduling: jest.fn().mockResolvedValue(undefined) }));
jest.mock("@/lib/scheduling/workspace-scope", () => ({ resolveSchedulingWorkspace: jest.fn() }));
jest.mock("@/lib/mcp/tools/schedule-workspaces", () => ({
  scheduleWorkspaceChoices: jest.fn().mockResolvedValue(undefined),
  loadTeamCalendar: jest.fn(),
}));

const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const DAY = { view: "day", date: "2099-01-05", timeZone: "UTC" } as const;
const getPostsBetween = jest.fn();

function post(overrides: Record<string, unknown>) {
  return {
    id: "post-1",
    message: "Hello",
    status: "scheduled",
    accountIds: ["x-1"],
    errorMessage: null,
    scheduledFor: new Date("2099-01-05T09:00:00Z"),
    ...overrides,
  };
}

function entries(result: Awaited<ReturnType<typeof getSchedule>>) {
  return result.days.find((day) => day.date === "2099-01-05")!.entries;
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(PostsModel).mockImplementation(() => ({ getPostsBetween }) as never);
  getPostsBetween.mockResolvedValue([]);
  jest.mocked(prisma.userPublishingPreferences.findUnique).mockResolvedValue(null);
  jest.mocked(getUserPostingSlots).mockResolvedValue([{ time: "09:00", weekdays: EVERY_DAY }]);
  jest.mocked(loadWorkspaceSlotScopes).mockResolvedValue([]);
  jest.mocked(requireBigBangScheduling).mockResolvedValue(undefined);
  jest.mocked(prisma.connectedAccount.count).mockResolvedValue(1);
  jest.mocked(prisma.connectedAccount.findMany).mockResolvedValue([
    { id: "x-1", platform: "x" },
    { id: "bluesky-1", platform: "bluesky" },
  ] as never);
});

it("advertises categoryId on the schedule input", () => {
  expect(showScheduleSchema.shape).toHaveProperty("categoryId");
});

it.each([
  ["2027-01-12", "Jan 11–17, 2027"],
  ["2026-07-28", "Jul 27–Aug 2, 2026"],
  ["2026-12-30", "Dec 28, 2026–Jan 3, 2027"],
])("labels the inclusive Monday–Sunday week containing %s", async (date, label) => {
  const result = await getSchedule("user", { view: "week", date, timeZone: "Europe/Sofia" });
  // ICU versions vary in the spacing around the range separator.
  expect(result.periodLabel.replaceAll(/\s*–\s*/g, "–")).toBe(label);
});

describe("without advanced scheduling", () => {
  it("keeps the general slots and the original post query", async () => {
    const result = await getSchedule("user", DAY);

    expect(getUserPostingSlots).toHaveBeenCalledWith("user");
    expect(loadWorkspaceSlotScopes).not.toHaveBeenCalled();
    expect(getPostsBetween).toHaveBeenCalledWith(expect.any(Date), expect.any(Date));
    expect(entries(result)).toEqual([
      expect.objectContaining({ id: "slot:2099-01-05T09:00", kind: "slot", platforms: [], status: "open" }),
    ]);
    expect(showScheduleOutputSchema.safeParse(result).success).toBe(true);
  });

  it("links a post with YouTube to the web app and keeps YouTube's errors out", async () => {
    getPostsBetween.mockResolvedValue([
      post({ id: "video", status: "failed", errorMessage: "Said by YouTube" }),
      post({ id: "post-2", status: "failed", errorMessage: "Said by X" }),
    ]);
    jest.mocked(youtubePostIds).mockResolvedValueOnce(new Set(["video"]));

    const result = await getSchedule("user", DAY);

    expect(youtubePostIds).toHaveBeenCalledWith("user", ["video", "post-2"]);
    expect(entries(result)).toEqual([
      expect.objectContaining({
        postId: "video",
        errorMessage: null,
        webUrl: expect.stringMatching(/^https?:.*\/posts\/video$/),
      }),
      expect.not.objectContaining({ webUrl: expect.anything() }),
    ]);
    expect(entries(result)[1].errorMessage).toBe("Said by X");
    expect(showScheduleOutputSchema.safeParse(result).success).toBe(true);
  });

  it("shows a published post at the moment it went out", async () => {
    getPostsBetween.mockResolvedValue([
      post({ status: "published", publishedAt: new Date("2099-01-05T09:07:00Z") }),
      post({ id: "post-2", scheduledFor: new Date("2099-01-05T11:00:00Z") }),
    ]);

    const posts = entries(await getSchedule("user", DAY)).filter((entry) => entry.kind === "post");

    expect(posts.map((entry) => entry.at)).toEqual(["2099-01-05T09:07:00.000Z", "2099-01-05T11:00:00.000Z"]);
  });

  it("does not show slots for a team workspace", async () => {
    jest.mocked(loadTeamCalendar).mockResolvedValue({
      workspace: { id: "ws-1", name: "Team", color: "blue" },
      markers: [],
      permissions: { canReadAccounts: true, canEdit: true, canApprove: false, canSchedule: false },
      posts: [],
    } as never);

    const result = await getSchedule("user", { ...DAY, workspaceId: "ws-1" });

    expect(entries(result)).toEqual([]);
    expect(resolveSchedulingWorkspace).not.toHaveBeenCalled();
  });

  it("refuses a category filter unless the account has the feature", async () => {
    jest.mocked(requireBigBangScheduling).mockRejectedValue(new ForbiddenError("Advanced scheduling is not enabled"));

    await expect(getSchedule("user", { ...DAY, categoryId: "cat-1" })).rejects.toThrow("not enabled");
    expect(getPostsBetween).not.toHaveBeenCalled();
  });
});

describe("with advanced scheduling", () => {
  const access = { bigBangEnabled: true };

  it("lists a staggered post once per distinct time with only that time's platforms", async () => {
    getPostsBetween.mockResolvedValue([
      post({
        accountIds: ["x-1", "bluesky-1"],
        accountSchedules: [
          { accountId: "x-1", scheduledFor: new Date("2099-01-05T09:00:00Z") },
          { accountId: "bluesky-1", scheduledFor: new Date("2099-01-05T10:30:00Z") },
        ],
      }),
    ]);

    const result = await getSchedule("user", DAY, access);

    const posts = entries(result).filter((entry) => entry.kind === "post");
    expect(posts).toEqual([
      expect.objectContaining({
        postId: "post-1",
        at: "2099-01-05T09:00:00.000Z",
        platforms: ["x"],
        status: "scheduled",
      }),
      expect.objectContaining({
        postId: "post-1",
        at: "2099-01-05T10:30:00.000Z",
        platforms: ["bluesky"],
        status: "scheduled",
      }),
    ]);
    expect(new Set(posts.map((entry) => entry.id)).size).toBe(2);
    expect(result.summary.scheduledCount).toBe(2);
    expect(showScheduleOutputSchema.safeParse(result).success).toBe(true);
  });

  it("reports each time's own outcome for a partly published post", async () => {
    getPostsBetween.mockResolvedValue([
      post({
        status: "failed",
        scheduledFor: new Date("2020-01-05T09:00:00Z"),
        accountIds: ["x-1", "bluesky-1"],
        errorMessage: "Failed on 1 platform(s)",
        accountSchedules: [
          { accountId: "x-1", scheduledFor: new Date("2020-01-05T09:00:00Z") },
          { accountId: "bluesky-1", scheduledFor: new Date("2020-01-05T10:00:00Z") },
        ],
        accountResults: {
          "x-1": { accountId: "x-1", platform: "x", success: true },
          "bluesky-1": { accountId: "bluesky-1", platform: "bluesky", success: false, message: "boom" },
        },
      }),
    ]);

    const result = await getSchedule("user", { ...DAY, date: "2020-01-05" }, access);

    const posts = result.days
      .find((day) => day.date === "2020-01-05")!
      .entries.filter((entry) => entry.kind === "post");
    expect(posts).toEqual([
      expect.objectContaining({ platforms: ["x"], status: "published", errorMessage: null }),
      expect.objectContaining({ platforms: ["bluesky"], status: "failed", errorMessage: "boom" }),
    ]);
    expect(result.summary).toMatchObject({ publishedCount: 1, failedCount: 1 });
  });

  it("labels account slots and tracks occupancy per account", async () => {
    jest.mocked(loadWorkspaceSlotScopes).mockResolvedValue([
      { accountId: null, categoryId: null, slots: [{ time: "09:00", weekdays: EVERY_DAY }] },
      { accountId: "x-1", categoryId: null, slots: [{ time: "10:00", weekdays: EVERY_DAY }] },
    ]);
    getPostsBetween.mockResolvedValue([
      // A Bluesky post at the X slot minute must not hide the X slot.
      post({ id: "post-b", accountIds: ["bluesky-1"], scheduledFor: new Date("2099-01-05T10:00:00Z") }),
    ]);

    const result = await getSchedule("user", DAY, access);

    expect(getUserPostingSlots).not.toHaveBeenCalled();
    expect(entries(result).filter((entry) => entry.kind === "slot")).toEqual([
      expect.objectContaining({ id: "slot:2099-01-05T09:00", platforms: [] }),
      expect.objectContaining({ id: "slot:2099-01-05T10:00:x-1", platforms: ["x"] }),
    ]);

    // An X post at that minute does.
    getPostsBetween.mockResolvedValue([
      post({ id: "post-x", accountIds: ["x-1"], scheduledFor: new Date("2099-01-05T10:00:00Z") }),
    ]);
    const occupied = await getSchedule("user", DAY, access);
    expect(entries(occupied).filter((entry) => entry.kind === "slot")).toEqual([
      expect.objectContaining({ id: "slot:2099-01-05T09:00" }),
    ]);
  });

  it("filters by category and shows that category's effective slots", async () => {
    jest.mocked(loadWorkspaceSlotScopes).mockResolvedValue([
      { accountId: null, categoryId: null, slots: [{ time: "09:00", weekdays: EVERY_DAY }] },
      { accountId: "x-1", categoryId: null, slots: [{ time: "10:00", weekdays: EVERY_DAY }] },
      { accountId: null, categoryId: "cat-1", slots: [{ time: "11:00", weekdays: EVERY_DAY }] },
      { accountId: "bluesky-1", categoryId: "cat-1", slots: [{ time: "12:00", weekdays: EVERY_DAY }] },
    ]);

    const result = await getSchedule("user", { ...DAY, categoryId: "cat-1" }, access);

    expect(getPostsBetween).toHaveBeenCalledWith(expect.any(Date), expect.any(Date), { category: "cat-1" });
    // The category's own slots win over general and account-specific slots;
    // Bluesky has its own category+account slots.
    expect(entries(result).filter((entry) => entry.kind === "slot")).toEqual([
      expect.objectContaining({ id: "slot:2099-01-05T11:00", platforms: [] }),
      expect.objectContaining({ id: "slot:2099-01-05T12:00:bluesky-1", platforms: ["bluesky"] }),
    ]);
  });

  it("keeps slot occupancy independent of the category filter", async () => {
    jest.mocked(loadWorkspaceSlotScopes).mockResolvedValue([
      { accountId: null, categoryId: null, slots: [{ time: "09:00", weekdays: EVERY_DAY }] },
      { accountId: null, categoryId: "cat-1", slots: [{ time: "11:00", weekdays: EVERY_DAY }] },
    ]);
    // The post at 11:00 belongs to another category: it is not listed, but it still takes the slot.
    getPostsBetween.mockImplementation(async (_start: Date, _end: Date, options?: { category?: string }) =>
      options?.category
        ? []
        : [post({ id: "other", categoryId: "cat-2", scheduledFor: new Date("2099-01-05T11:00:00Z") })],
    );

    const result = await getSchedule("user", { ...DAY, categoryId: "cat-1" }, access);

    expect(entries(result).filter((entry) => entry.kind === "post")).toEqual([]);
    expect(entries(result).filter((entry) => entry.kind === "slot")).toEqual([]);
    expect(result.summary.openSlotCount).toBe(0);
  });

  it("calls a staggered group failed only for a terminal failure", async () => {
    getPostsBetween.mockResolvedValue([
      post({
        status: "scheduled",
        scheduledFor: new Date("2099-01-05T11:00:00Z"),
        accountIds: ["x-1", "bluesky-1", "mastodon-1"],
        // bluesky-1 waits for an automatic retry; mastodon-1 has not been attempted yet.
        errorDetails: { retryAccountIds: ["bluesky-1"] },
        accountSchedules: [
          { accountId: "x-1", scheduledFor: new Date("2099-01-05T09:00:00Z") },
          { accountId: "bluesky-1", scheduledFor: new Date("2099-01-05T10:00:00Z") },
          { accountId: "mastodon-1", scheduledFor: new Date("2099-01-05T11:00:00Z") },
        ],
        accountResults: {
          "x-1": { accountId: "x-1", platform: "x", success: true },
          "bluesky-1": { accountId: "bluesky-1", platform: "bluesky", success: false, error: "LOCAL_RATE_LIMIT" },
        },
      }),
    ]);

    const result = await getSchedule("user", DAY, access);

    expect(entries(result).filter((entry) => entry.kind === "post")).toEqual([
      expect.objectContaining({ platforms: ["x"], status: "published" }),
      expect.objectContaining({ platforms: ["bluesky"], status: "scheduled", errorMessage: null }),
      expect.objectContaining({ at: "2099-01-05T11:00:00.000Z", status: "scheduled" }),
    ]);
    expect(result.summary.failedCount).toBe(0);
  });

  it("shows a team workspace's own slots", async () => {
    jest.mocked(loadTeamCalendar).mockResolvedValue({
      workspace: { id: "ws-1", name: "Team", color: "blue" },
      markers: [],
      permissions: { canReadAccounts: true, canEdit: true, canApprove: false, canSchedule: false },
      posts: [
        {
          id: "team-post",
          message: "Team plan",
          scheduledFor: new Date("2099-01-05T09:00:00Z"),
          status: "scheduled",
          platforms: ["x"],
          workflowState: "Approved",
          errorMessage: null,
        },
      ],
    } as never);
    jest.mocked(resolveSchedulingWorkspace).mockResolvedValue({ workspaceId: "ws-1", ownerId: "owner" });
    jest.mocked(loadWorkspaceSlotScopes).mockResolvedValue([
      {
        accountId: null,
        categoryId: null,
        slots: [
          { time: "09:00", weekdays: EVERY_DAY },
          { time: "14:00", weekdays: EVERY_DAY },
        ],
      },
    ]);

    const result = await getSchedule("user", { ...DAY, workspaceId: "ws-1" }, access);

    expect(resolveSchedulingWorkspace).toHaveBeenCalledWith("user", "ws-1", "read");
    expect(loadWorkspaceSlotScopes).toHaveBeenCalledWith({ workspaceId: "ws-1", ownerId: "owner" }, true);
    expect(getPostsBetween).not.toHaveBeenCalled();
    expect(entries(result).map((entry) => [entry.kind, entry.localTime])).toEqual([
      ["post", "9:00 AM"],
      ["slot", "2:00 PM"],
    ]);
    expect(result.summary.openSlotCount).toBe(1);
  });
});
