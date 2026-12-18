import {
  dueStaggeredAccountIds,
  groupAccountsByPublishTime,
  nextStaggeredScheduledFor,
  planAccountSchedules,
  remainingStaggeredAccountIds,
  withoutFailedAccountResults,
} from "@/lib/posting/account-schedules";
import type { AccountPublishResult, AccountResultsMap } from "@/types";

const now = new Date("2026-06-01T10:00:00Z");
const at = (iso: string) => new Date(iso);
const result = (accountId: string, success: boolean): AccountPublishResult => ({
  accountId,
  platform: "x",
  success,
  completedAt: "2026-06-01T09:00:00Z",
});

describe("planAccountSchedules", () => {
  it("collapses equal times to a plain scheduledFor with no rows", () => {
    const plan = planAccountSchedules({
      mode: "schedule",
      accountIds: ["a", "b"],
      requested: [
        { accountId: "a", scheduledFor: at("2026-06-02T09:00:00Z") },
        { accountId: "b", scheduledFor: at("2026-06-02T09:00:00Z") },
      ],
      now,
    });
    expect(plan).toEqual({ scheduledFor: at("2026-06-02T09:00:00Z"), rows: [] });
  });

  it("keeps one row per account and points at the earliest time", () => {
    const plan = planAccountSchedules({
      mode: "schedule",
      accountIds: ["a", "b", "c"],
      requested: [
        { accountId: "b", scheduledFor: at("2026-06-02T12:00:00Z") },
        { accountId: "a", scheduledFor: at("2026-06-02T09:00:00Z") },
      ],
      now,
    });
    expect(plan.scheduledFor).toEqual(at("2026-06-02T09:00:00Z"));
    // The unspecified account gets the earliest time.
    expect(plan.rows).toEqual([
      { accountId: "a", scheduledFor: at("2026-06-02T09:00:00Z") },
      { accountId: "b", scheduledFor: at("2026-06-02T12:00:00Z") },
      { accountId: "c", scheduledFor: at("2026-06-02T09:00:00Z") },
    ]);
  });

  it("rejects past times, unknown accounts and duplicates", () => {
    const base = { mode: "schedule" as const, accountIds: ["a", "b"], now };
    expect(() =>
      planAccountSchedules({ ...base, requested: [{ accountId: "a", scheduledFor: at("2026-06-01T09:59:00Z") }] }),
    ).toThrow(/future/);
    expect(() =>
      planAccountSchedules({ ...base, requested: [{ accountId: "x", scheduledFor: at("2026-06-02T09:00:00Z") }] }),
    ).toThrow(/post's accounts/);
    expect(() =>
      planAccountSchedules({
        ...base,
        requested: [
          { accountId: "a", scheduledFor: at("2026-06-02T09:00:00Z") },
          { accountId: "a", scheduledFor: at("2026-06-02T10:00:00Z") },
        ],
      }),
    ).toThrow(/more than once/);
  });

  it("allows past planned times on drafts, keeps distinct rows and no pointer", () => {
    const plan = planAccountSchedules({
      mode: "draft",
      accountIds: ["a", "b"],
      requested: [
        { accountId: "a", scheduledFor: at("2026-05-01T09:00:00Z") },
        { accountId: "b", scheduledFor: at("2026-05-02T09:00:00Z") },
      ],
      now,
    });
    expect(plan.scheduledFor).toBeNull();
    expect(plan.rows).toHaveLength(2);
  });

  it("syncs rows when the account list changes: drops removed, adds new at the earliest time", () => {
    const existingRows = [
      { accountId: "a", scheduledFor: at("2026-06-02T08:00:00Z") },
      { accountId: "b", scheduledFor: at("2026-06-02T12:00:00Z") },
      { accountId: "c", scheduledFor: at("2026-06-02T14:00:00Z") },
    ];
    const plan = planAccountSchedules({ mode: "schedule", accountIds: ["b", "c", "e"], existingRows, now });
    expect(plan.scheduledFor).toEqual(at("2026-06-02T12:00:00Z"));
    expect(plan.rows).toEqual([
      { accountId: "b", scheduledFor: at("2026-06-02T12:00:00Z") },
      { accountId: "c", scheduledFor: at("2026-06-02T14:00:00Z") },
      { accountId: "e", scheduledFor: at("2026-06-02T12:00:00Z") },
    ]);

    // Dropping down to accounts that share one time is no longer staggered.
    expect(planAccountSchedules({ mode: "schedule", accountIds: ["b", "e"], existingRows, now })).toEqual({
      scheduledFor: at("2026-06-02T12:00:00Z"),
      rows: [],
    });
  });

  it("applies a plain time to unattempted accounts only and keeps frozen rows", () => {
    const plan = planAccountSchedules({
      mode: "schedule",
      accountIds: ["a", "b"],
      attemptedAccountIds: ["a"],
      existingRows: [
        { accountId: "a", scheduledFor: at("2026-06-01T08:00:00Z") },
        { accountId: "b", scheduledFor: at("2026-06-01T12:00:00Z") },
      ],
      plainScheduledFor: at("2026-06-03T09:00:00Z"),
      now,
    });
    expect(plan.scheduledFor).toEqual(at("2026-06-03T09:00:00Z"));
    expect(plan.rows).toEqual([
      { accountId: "a", scheduledFor: at("2026-06-01T08:00:00Z") },
      { accountId: "b", scheduledFor: at("2026-06-03T09:00:00Z") },
    ]);
  });

  it("is not staggered when there are no rows and no request", () => {
    expect(planAccountSchedules({ mode: "schedule", accountIds: ["a"], now })).toEqual({
      scheduledFor: null,
      rows: [],
    });
  });
});

describe("dispatcher helpers", () => {
  const rows = [
    { accountId: "a", scheduledFor: at("2026-06-01T09:00:00Z") },
    { accountId: "b", scheduledFor: at("2026-06-01T10:00:00Z") },
    { accountId: "c", scheduledFor: at("2026-06-01T11:00:00Z") },
  ];

  it("dueStaggeredAccountIds returns unattempted accounts whose own time arrived", () => {
    const post = { scheduledFor: rows[0].scheduledFor, accountIds: ["a", "b", "c"], accountSchedules: rows };
    expect(dueStaggeredAccountIds(post, now)).toEqual(["a", "b"]);
    expect(dueStaggeredAccountIds(post, at("2026-06-01T08:59:00Z"))).toEqual([]);
  });

  it("never re-dispatches accounts with an entry in accountResults, success or failure", () => {
    const accountResults: AccountResultsMap = { a: result("a", true), b: result("b", false) };
    const post = {
      scheduledFor: rows[2].scheduledFor,
      accountIds: ["a", "b", "c"],
      accountSchedules: rows,
      accountResults,
    };
    expect(dueStaggeredAccountIds(post, at("2026-06-01T12:00:00Z"))).toEqual(["c"]);
    expect(remainingStaggeredAccountIds(post)).toEqual(["c"]);
  });

  it("falls back to Post.scheduledFor for accounts without a row", () => {
    const post = { scheduledFor: at("2026-06-01T09:30:00Z"), accountIds: ["a", "z"], accountSchedules: [rows[0]] };
    expect(dueStaggeredAccountIds(post, now)).toEqual(["a", "z"]);
  });

  it("nextStaggeredScheduledFor is the earliest unattempted time", () => {
    expect(nextStaggeredScheduledFor(rows, { a: result("a", true) })).toEqual(rows[1].scheduledFor);
    expect(
      nextStaggeredScheduledFor(rows, { a: result("a", true), b: result("b", true), c: result("c", false) }),
    ).toBeNull();
  });

  it("withoutFailedAccountResults keeps successes so failed accounts become due again", () => {
    const kept = withoutFailedAccountResults({ a: result("a", true), b: result("b", false) });
    expect(Object.keys(kept ?? {})).toEqual(["a"]);
    expect(withoutFailedAccountResults({ b: result("b", false) })).toBeNull();

    // After a retry reset the failed account is due again once its new time arrives.
    const post = {
      scheduledFor: at("2026-06-02T09:00:00Z"),
      accountIds: ["a", "b"],
      accountSchedules: [
        { accountId: "a", scheduledFor: at("2026-06-01T09:00:00Z") },
        { accountId: "b", scheduledFor: at("2026-06-02T09:00:00Z") },
      ],
      accountResults: kept,
    };
    expect(dueStaggeredAccountIds(post, at("2026-06-02T09:00:00Z"))).toEqual(["b"]);
  });
});

it("groups accounts by publish time for credential checks", () => {
  const groups = groupAccountsByPublishTime(
    ["a", "b", "c"],
    [
      { accountId: "a", scheduledFor: at("2026-06-02T09:00:00Z") },
      { accountId: "b", scheduledFor: at("2026-06-02T10:00:00Z") },
      { accountId: "c", scheduledFor: at("2026-06-02T09:00:00Z") },
    ],
    at("2026-06-02T09:00:00Z"),
  );
  expect(groups.map((group) => group.accountIds)).toEqual([["a", "c"], ["b"]]);
  expect(groupAccountsByPublishTime(["a"], [], at("2026-06-02T09:00:00Z"))).toHaveLength(1);
});
