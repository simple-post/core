import {
  canStaggerPlatforms,
  distinctPlatforms,
  earliestWallTime,
  effectivePlatformTimes,
  originalScheduleFromPost,
  platformTimesFromSchedules,
  publishedAccountIds,
  resolveScheduleTimes,
  scheduleFromNextSlots,
  staggeredScheduleErrors,
  toWallTime,
} from "@/lib/scheduling/per-platform-times";

const accounts = [
  { id: "x1", platform: "x" },
  { id: "x2", platform: "x" },
  { id: "bs1", platform: "bluesky" },
];

function local(date: string, time: string) {
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  return new Date(year, month - 1, day, hour, minute);
}

describe("per-platform schedule times", () => {
  it("groups accounts by normalized platform", () => {
    expect(distinctPlatforms([...accounts, { id: "tw", platform: "twitter" }])).toEqual(["x", "bluesky"]);
    expect(canStaggerPlatforms(accounts)).toBe(true);
    expect(canStaggerPlatforms(accounts.slice(0, 2))).toBe(false);
  });

  it("sends one plain time when per-platform times are off", () => {
    const result = resolveScheduleTimes({
      accounts,
      perPlatform: false,
      platformTimes: { x: "2027-01-04T13:00", bluesky: "2027-01-04T14:00" },
      scheduledDate: "2027-01-04",
      scheduledTime: "13:00",
    });
    expect(result).toEqual({ kind: "single", scheduledFor: local("2027-01-04", "13:00") });
  });

  it("expands platform times to every account of that platform", () => {
    const result = resolveScheduleTimes({
      accounts,
      perPlatform: true,
      platformTimes: { x: "2027-01-04T13:00", bluesky: "2027-01-04T14:00" },
      scheduledDate: "2027-01-04",
      scheduledTime: "13:00",
    });
    expect(result).toEqual({
      kind: "staggered",
      earliest: local("2027-01-04", "13:00"),
      accountSchedules: [
        { accountId: "x1", scheduledFor: local("2027-01-04", "13:00").toISOString() },
        { accountId: "x2", scheduledFor: local("2027-01-04", "13:00").toISOString() },
        { accountId: "bs1", scheduledFor: local("2027-01-04", "14:00").toISOString() },
      ],
    });
  });

  it("collapses equal per-platform times to a plain time", () => {
    const result = resolveScheduleTimes({
      accounts,
      perPlatform: true,
      platformTimes: { x: "2027-01-04T13:00", bluesky: "2027-01-04T13:00" },
      scheduledDate: "2027-01-04",
      scheduledTime: "13:00",
    });
    expect(result).toEqual({ kind: "single", scheduledFor: local("2027-01-04", "13:00") });
  });

  it("uses the single time for platforms without their own time", () => {
    const result = resolveScheduleTimes({
      accounts,
      perPlatform: true,
      platformTimes: { bluesky: "2027-01-04T15:30" },
      scheduledDate: "2027-01-04",
      scheduledTime: "13:00",
    });
    expect(result.kind).toBe("staggered");
    if (result.kind === "staggered") {
      expect(result.accountSchedules.map((entry) => entry.scheduledFor)).toEqual([
        local("2027-01-04", "13:00").toISOString(),
        local("2027-01-04", "13:00").toISOString(),
        local("2027-01-04", "15:30").toISOString(),
      ]);
    }
  });

  it("ignores per-platform times when only one platform is selected", () => {
    const result = resolveScheduleTimes({
      accounts: accounts.slice(0, 2),
      perPlatform: true,
      platformTimes: { x: "2027-02-01T09:00" },
      scheduledDate: "2027-01-04",
      scheduledTime: "13:00",
    });
    expect(result).toEqual({ kind: "single", scheduledFor: local("2027-01-04", "13:00") });
  });

  it("reports the platform whose time is invalid", () => {
    expect(
      resolveScheduleTimes({
        accounts,
        perPlatform: true,
        platformTimes: { bluesky: "2027-13-40T99:00" },
        scheduledDate: "2027-01-04",
        scheduledTime: "13:00",
      }),
    ).toEqual({ kind: "invalid", platform: "bluesky" });
    expect(
      resolveScheduleTimes({ accounts, perPlatform: false, platformTimes: {}, scheduledDate: "", scheduledTime: "" }),
    ).toEqual({ kind: "invalid", platform: null });
  });

  it("flags per-platform times in the past only for a staggered schedule", () => {
    const now = local("2027-01-04", "12:00");
    const input = {
      accounts,
      platformTimes: { x: "2027-01-04T13:00", bluesky: "2027-01-03T09:00" },
      scheduledDate: "2027-01-04",
      scheduledTime: "13:00",
      now,
    };
    expect(Object.keys(staggeredScheduleErrors({ ...input, perPlatform: true }))).toEqual(["bluesky"]);
    expect(staggeredScheduleErrors({ ...input, perPlatform: false })).toEqual({});
    expect(staggeredScheduleErrors({ ...input, accounts: accounts.slice(0, 2), perPlatform: true })).toEqual({});
  });

  it("fills missing platforms and finds the earliest time", () => {
    const times = effectivePlatformTimes(["x", "bluesky"], { bluesky: "2027-01-05T08:00" }, "2027-01-04T13:00");
    expect(times).toEqual({ x: "2027-01-04T13:00", bluesky: "2027-01-05T08:00" });
    expect(earliestWallTime(times)).toBe("2027-01-04T13:00");
    expect(earliestWallTime({})).toBeNull();
  });
});

describe("prefilling from a staggered post", () => {
  it("derives per-platform times from per-account schedules", () => {
    const result = platformTimesFromSchedules(accounts, [
      { accountId: "x1", scheduledFor: local("2027-01-04", "13:00") },
      { accountId: "x2", scheduledFor: local("2027-01-04", "13:00").toISOString() },
      { accountId: "bs1", scheduledFor: local("2027-01-04", "14:00").toISOString() },
    ]);
    expect(result).toEqual({
      perPlatform: true,
      platformTimes: { x: "2027-01-04T13:00", bluesky: "2027-01-04T14:00" },
    });
  });

  it("takes the earliest time when accounts of one platform differ", () => {
    const result = platformTimesFromSchedules(accounts, [
      { accountId: "x1", scheduledFor: local("2027-01-04", "15:00") },
      { accountId: "x2", scheduledFor: local("2027-01-04", "13:00") },
      { accountId: "bs1", scheduledFor: local("2027-01-04", "14:00") },
    ]);
    expect(result.platformTimes.x).toBe("2027-01-04T13:00");
  });

  it("is not per-platform without schedules, unknown accounts or distinct times", () => {
    expect(platformTimesFromSchedules(accounts, undefined)).toEqual({ perPlatform: false, platformTimes: {} });
    expect(
      platformTimesFromSchedules(accounts, [{ accountId: "gone", scheduledFor: local("2027-01-04", "13:00") }]),
    ).toEqual({ perPlatform: false, platformTimes: {} });
    expect(
      platformTimesFromSchedules(accounts, [
        { accountId: "x1", scheduledFor: local("2027-01-04", "13:00") },
        { accountId: "bs1", scheduledFor: local("2027-01-04", "13:00") },
      ]).perPlatform,
    ).toBe(false);
  });
});

describe("next slot results", () => {
  it("becomes one plain time when every platform shares it", () => {
    const at = local("2027-01-04", "13:00").toISOString();
    expect(
      scheduleFromNextSlots([
        { platform: "x", scheduledFor: at },
        { platform: "bluesky", scheduledFor: at },
      ]),
    ).toEqual({
      perPlatform: false,
      platformTimes: { x: toWallTime(new Date(at)), bluesky: toWallTime(new Date(at)) },
      earliest: "2027-01-04T13:00",
    });
  });

  it("becomes per-platform times when they differ", () => {
    const result = scheduleFromNextSlots([
      { platform: "x", scheduledFor: local("2027-01-04", "13:00").toISOString() },
      { platform: "bluesky", scheduledFor: local("2027-01-04", "14:00").toISOString() },
    ]);
    expect(result).toEqual({
      perPlatform: true,
      platformTimes: { x: "2027-01-04T13:00", bluesky: "2027-01-04T14:00" },
      earliest: "2027-01-04T13:00",
    });
  });

  it("returns null without usable results", () => {
    expect(scheduleFromNextSlots([])).toBeNull();
    expect(scheduleFromNextSlots([{ platform: "x", scheduledFor: "nope" }])).toBeNull();
  });
});

describe("editing a staggered post that is part-way through", () => {
  const now = new Date(2027, 0, 4, 12, 0);
  const rows = [
    { accountId: "x1", scheduledFor: local("2027-01-04", "09:00") },
    { accountId: "bs1", scheduledFor: local("2027-01-04", "14:00") },
  ];
  const twoPlatforms = [accounts[0], accounts[2]];

  it("finds the accounts that already published", () => {
    expect(publishedAccountIds({ accountSchedules: rows, accountResults: { x1: { success: true } } })).toEqual(
      new Set(["x1"]),
    );
    expect(publishedAccountIds({ accountSchedules: rows, accountResults: { x1: { success: false } } })).toEqual(
      new Set(),
    );
    // A post that is not staggered never locks accounts.
    expect(publishedAccountIds({ accountSchedules: [], accountResults: { x1: { success: true } } })).toEqual(new Set());
  });

  it("does not flag or submit a published platform's past time", () => {
    const input = {
      accounts: twoPlatforms,
      perPlatform: true,
      platformTimes: { x: "2027-01-04T09:00", bluesky: "2027-01-04T14:00" },
      scheduledDate: "2027-01-04",
      scheduledTime: "14:00",
      now,
    };
    expect(staggeredScheduleErrors(input)).toEqual({ x: expect.any(String) });
    expect(staggeredScheduleErrors({ ...input, lockedAccountIds: new Set(["x1"]) })).toEqual({});

    const result = resolveScheduleTimes({ ...input, lockedAccountIds: new Set(["x1"]) });
    expect(result).toEqual({ kind: "single", scheduledFor: local("2027-01-04", "14:00") });
  });

  it("leaves published accounts out of the submitted schedule", () => {
    const three = [...accounts, { id: "li1", platform: "linkedin" }];
    const staggered = resolveScheduleTimes({
      accounts: three,
      perPlatform: true,
      platformTimes: { x: "2027-01-04T09:00", bluesky: "2027-01-04T14:00", linkedin: "2027-01-04T15:00" },
      scheduledDate: "2027-01-04",
      scheduledTime: "09:00",
      lockedAccountIds: new Set(["x1", "x2"]),
    });
    expect(staggered).toMatchObject({
      kind: "staggered",
      accountSchedules: [
        { accountId: "bs1", scheduledFor: local("2027-01-04", "14:00").toISOString() },
        { accountId: "li1", scheduledFor: local("2027-01-04", "15:00").toISOString() },
      ],
    });
    const result = resolveScheduleTimes({
      accounts: [...accounts],
      perPlatform: true,
      platformTimes: { x: "2027-01-04T09:00", bluesky: "2027-01-04T14:00" },
      scheduledDate: "2027-01-04",
      scheduledTime: "14:00",
      lockedAccountIds: new Set(["bs1"]),
    });
    // Only the x accounts remain: one platform left, so the single time applies to both and bs1 is not submitted.
    expect(result).toEqual({ kind: "single", scheduledFor: local("2027-01-04", "14:00") });
  });
});

describe("accounts of one platform with different times", () => {
  const rows = [
    { accountId: "x1", scheduledFor: local("2027-01-04", "10:00") },
    { accountId: "x2", scheduledFor: local("2027-01-04", "12:00") },
    { accountId: "bs1", scheduledFor: local("2027-01-04", "15:00") },
  ];
  const original = originalScheduleFromPost(accounts, rows, local("2027-01-04", "10:00"))!;
  const inputs = {
    accounts,
    perPlatform: true,
    platformTimes: { ...original.platformWalls },
    scheduledDate: "2027-01-04",
    scheduledTime: "10:00",
    original,
  };

  it("keeps every account's own time when nothing was edited", () => {
    expect(original.perPlatform).toBe(true);
    const result = resolveScheduleTimes(inputs);
    expect(result).toEqual({
      kind: "staggered",
      earliest: local("2027-01-04", "10:00"),
      accountSchedules: rows.map((row) => ({ accountId: row.accountId, scheduledFor: row.scheduledFor.toISOString() })),
    });
  });

  it("applies an edited platform time to that platform only", () => {
    const result = resolveScheduleTimes({
      ...inputs,
      platformTimes: { ...inputs.platformTimes, bluesky: "2027-01-04T16:00" },
    });
    expect(result).toMatchObject({
      kind: "staggered",
      accountSchedules: [
        { accountId: "x1", scheduledFor: rows[0].scheduledFor.toISOString() },
        { accountId: "x2", scheduledFor: rows[1].scheduledFor.toISOString() },
        { accountId: "bs1", scheduledFor: local("2027-01-04", "16:00").toISOString() },
      ],
    });
    const edited = resolveScheduleTimes({
      ...inputs,
      platformTimes: { ...inputs.platformTimes, x: "2027-01-04T11:00" },
    });
    expect(edited).toMatchObject({
      accountSchedules: [
        { accountId: "x1", scheduledFor: local("2027-01-04", "11:00").toISOString() },
        { accountId: "x2", scheduledFor: local("2027-01-04", "11:00").toISOString() },
        { accountId: "bs1", scheduledFor: rows[2].scheduledFor.toISOString() },
      ],
    });
  });

  it("keeps the stored times of a single platform until its time is edited", () => {
    const xOnly = accounts.slice(0, 2);
    const xRows = rows.slice(0, 2);
    const xOriginal = originalScheduleFromPost(xOnly, xRows, xRows[0].scheduledFor)!;
    const base = {
      accounts: xOnly,
      perPlatform: false,
      platformTimes: {},
      scheduledDate: "2027-01-04",
      scheduledTime: "10:00",
      original: xOriginal,
    };
    expect(xOriginal.perPlatform).toBe(false);
    expect(resolveScheduleTimes(base)).toMatchObject({
      kind: "staggered",
      accountSchedules: [
        { accountId: "x1", scheduledFor: xRows[0].scheduledFor.toISOString() },
        { accountId: "x2", scheduledFor: xRows[1].scheduledFor.toISOString() },
      ],
    });
    expect(resolveScheduleTimes({ ...base, scheduledTime: "11:30" })).toEqual({
      kind: "single",
      scheduledFor: local("2027-01-04", "11:30"),
    });
  });

  it("collapses to one time when the per-platform switch is turned off", () => {
    const result = resolveScheduleTimes({ ...inputs, perPlatform: false });
    expect(result).toEqual({ kind: "single", scheduledFor: local("2027-01-04", "10:00") });
  });
});
