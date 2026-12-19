import { nextRepeat, remainingRule, repeatPlan } from "@/lib/posting/repeat-dates";

const start = new Date(2028, 0, 31, 9, 30);
it("anchors monthly repeats to the original day and local time", () => {
  const plan = repeatPlan(start, { unit: "months", interval: 1, count: 4 });
  expect(plan.repeatDates).toEqual(
    [new Date(2028, 1, 29, 9, 30), new Date(2028, 2, 31, 9, 30), new Date(2028, 3, 30, 9, 30)].map((d) =>
      d.toISOString(),
    ),
  );
});
it("includes the end date, permits single posts and rolls long series forward", () => {
  const rule = { unit: "weeks" as const, interval: 2, count: 4 };
  expect(repeatPlan(start, { ...rule, until: "2028-02-28" }).repeatDates).toHaveLength(2);
  expect(repeatPlan(start, { ...rule, until: "2032-01-01" }).repeatRule?.until).toBe("2032-01-01");
  expect(repeatPlan(start, { ...rule, count: 53 }).repeatRule?.count).toBe(53);
  expect(repeatPlan(start, { ...rule, count: 1 })).toEqual({ repeatRule: null });
  expect(() => repeatPlan(start, { ...rule, until: "2027-01-01" })).toThrow();
  expect(repeatPlan(start, null)).toEqual({ repeatRule: null });
});
it("never ends and retains local time across DST", () => {
  const rule = { unit: "weeks" as const, interval: 1, count: null, timeZone: "America/New_York", anchorDay: 1 };
  let date = new Date("2026-03-01T14:00:00Z");
  date = nextRepeat(date, rule)!;
  expect(date.toISOString()).toBe("2026-03-08T13:00:00.000Z");
  for (let i = 0; i < 100; i++) date = nextRepeat(date, remainingRule(rule))!;
  expect(date.getUTCFullYear()).toBe(2028);
});
