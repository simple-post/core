import { repeatDates } from "@/lib/posting/repeat-dates";

const start = new Date(2028, 0, 31, 9, 30);
it("anchors monthly repeats to the original day and local time", () => {
  const dates = repeatDates(start, { unit: "months", interval: 1, count: 4 });
  expect(dates).toEqual(
    [new Date(2028, 1, 29, 9, 30), new Date(2028, 2, 31, 9, 30), new Date(2028, 3, 30, 9, 30)].map((d) =>
      d.toISOString(),
    ),
  );
});
it("includes the end date and rejects overlong or empty series", () => {
  const rule = { unit: "weeks" as const, interval: 2, count: 4 };
  expect(repeatDates(start, { ...rule, until: "2028-02-28" })).toHaveLength(2);
  expect(repeatDates(start, { ...rule, until: "2032-01-01" })).toEqual([]);
  expect(repeatDates(start, { ...rule, until: "2028-02-01" })).toEqual([]);
  expect(repeatDates(start, null)).toBeUndefined();
});
