import { bucketStart, bucketStarts, localWeekdayHour, resolvePeriod } from "@/lib/post-analytics/periods";

const now = new Date("2026-11-21T15:30:00Z"); // Saturday

describe("resolvePeriod", () => {
  it("resolves rolling periods ending now", () => {
    const period = resolvePeriod({ period: "last_7d", now });
    expect(period.start.toISOString()).toBe("2026-11-14T15:30:00.000Z");
    expect(period.end).toEqual(now);
    expect(period.previous).toEqual({ start: new Date("2026-11-07T15:30:00Z"), end: period.start });
    expect(period.granularity).toBe("day");
    expect(resolvePeriod({ period: "last_24h", now }).granularity).toBe("hour");
  });

  it("resolves calendar periods in the requested timezone", () => {
    const week = resolvePeriod({ period: "this_week", now, timeZone: "Europe/Berlin" });
    expect(week.start.toISOString()).toBe("2026-11-15T23:00:00.000Z"); // Monday 00:00 CET
    expect(week.previous?.start.toISOString()).toBe("2026-11-08T23:00:00.000Z");
    // Week-to-date compares with the same elapsed span of the previous week.
    expect(week.previous?.end.toISOString()).toBe("2026-11-14T15:30:00.000Z");

    const lastMonth = resolvePeriod({ period: "last_month", now, timeZone: "America/New_York" });
    expect(lastMonth.start.toISOString()).toBe("2026-10-01T04:00:00.000Z"); // EDT
    expect(lastMonth.end.toISOString()).toBe("2026-11-01T04:00:00.000Z");

    const year = resolvePeriod({ period: "this_year", now, timeZone: "UTC" });
    expect(year.start.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(year.previous).toEqual({ start: new Date("2025-01-01T00:00:00Z"), end: new Date("2025-11-21T15:30:00Z") });
    expect(year.granularity).toBe("week");
  });

  it("treats a date-only custom end as inclusive and rejects inverted ranges", () => {
    const custom = resolvePeriod({ from: "2026-11-01", to: "2026-11-03", timeZone: "UTC", now });
    expect(custom.period).toBe("custom");
    expect(custom.end.toISOString()).toBe("2026-11-04T00:00:00.000Z");
    expect(() => resolvePeriod({ from: "2026-11-05", to: "2026-11-01", now })).toThrow("after its start");
  });

  it("ends a date-only custom period at the next local midnight across DST changes", () => {
    // Europe/Berlin falls back on 2026-10-25 (25-hour day) and springs forward on 2026-03-29 (23-hour day).
    const fallBack = resolvePeriod({ from: "2026-10-25", to: "2026-10-25", timeZone: "Europe/Berlin", now });
    expect(fallBack.start.toISOString()).toBe("2026-10-24T22:00:00.000Z"); // 00:00 CEST
    expect(fallBack.end.toISOString()).toBe("2026-10-25T23:00:00.000Z"); // Oct 26 00:00 CET
    expect(fallBack.granularity).toBe("hour");

    const springForward = resolvePeriod({ from: "2026-03-29", to: "2026-03-29", timeZone: "Europe/Berlin", now });
    expect(springForward.start.toISOString()).toBe("2026-03-28T23:00:00.000Z"); // 00:00 CET
    expect(springForward.end.toISOString()).toBe("2026-03-29T22:00:00.000Z"); // Mar 30 00:00 CEST

    // A datetime "to" stays exclusive and exact.
    const exact = resolvePeriod({ from: "2026-10-25", to: "2026-10-25T12:00:00Z", timeZone: "Europe/Berlin", now });
    expect(exact.end.toISOString()).toBe("2026-10-25T12:00:00.000Z");
  });

  it("starts a local day at its first instant when DST skips midnight", () => {
    // Asia/Beirut springs forward at midnight on 2026-03-29: 00:00 +02 becomes 01:00 +03.
    const before = resolvePeriod({ from: "2026-03-28", to: "2026-03-28", timeZone: "Asia/Beirut", now });
    expect(before.start.toISOString()).toBe("2026-03-27T22:00:00.000Z"); // Mar 28 00:00 +02
    expect(before.end.toISOString()).toBe("2026-03-28T22:00:00.000Z"); // Mar 29 01:00 +03
    // A post at 23:30 local still belongs to March 28.
    const lateEvening = new Date("2026-03-28T21:30:00Z");
    expect(lateEvening >= before.start && lateEvening < before.end).toBe(true);

    const skipped = resolvePeriod({ from: "2026-03-29", to: "2026-03-29", timeZone: "Asia/Beirut", now });
    expect(skipped.start.toISOString()).toBe("2026-03-28T22:00:00.000Z");
    expect(bucketStarts(before.start, skipped.end, "day", "Asia/Beirut").map((date) => date.toISOString())).toEqual([
      "2026-03-27T22:00:00.000Z",
      "2026-03-28T22:00:00.000Z",
    ]);
  });

  it("falls back to UTC for unknown timezones and starts all_time at the first post", () => {
    const period = resolvePeriod({
      period: "all_time",
      timeZone: "Mars/Olympus",
      now,
      earliest: new Date("2025-03-01Z"),
    });
    expect(period.timeZone).toBe("UTC");
    expect(period.start.toISOString()).toBe("2025-03-01T00:00:00.000Z");
    expect(period.previous).toBeNull();
    expect(period.granularity).toBe("month");
  });

  it("never produces more than ~400 buckets", () => {
    expect(resolvePeriod({ period: "last_365d", granularity: "hour", now }).granularity).toBe("day");
    expect(
      resolvePeriod({ period: "all_time", granularity: "day", now, earliest: new Date("2022-01-01Z") }).granularity,
    ).toBe("week");
  });
});

describe("buckets", () => {
  it("creates local day buckets across a DST change", () => {
    const buckets = bucketStarts(
      new Date("2026-10-24T22:00:00Z"),
      new Date("2026-10-27T23:00:00Z"),
      "day",
      "Europe/Berlin",
    );
    expect(buckets.map((bucket) => bucket.toISOString())).toEqual([
      "2026-10-24T22:00:00.000Z", // Oct 25 00:00 CEST (clocks change at 03:00)
      "2026-10-25T23:00:00.000Z", // Oct 26 00:00 CET
      "2026-10-26T23:00:00.000Z",
    ]);
  });

  it("creates one bucket per local hour on a 25-hour fall-back day", () => {
    const period = resolvePeriod({ from: "2026-10-25", to: "2026-10-25", timeZone: "Europe/Berlin", now });
    const buckets = bucketStarts(period.start, period.end, "hour", period.timeZone);
    expect(buckets).toHaveLength(25);
    expect(buckets[0].toISOString()).toBe("2026-10-24T22:00:00.000Z");
    expect(buckets.at(-1)!.toISOString()).toBe("2026-10-25T22:00:00.000Z"); // 23:00 CET, the final hour
    // Both 02:00 hours (CEST, then CET) get their own bucket, and hours after the change line up.
    expect(bucketStart(new Date("2026-10-25T00:30:00Z"), "hour", "Europe/Berlin").toISOString()).toBe(
      "2026-10-25T00:00:00.000Z",
    );
    expect(bucketStart(new Date("2026-10-25T01:30:00Z"), "hour", "Europe/Berlin").toISOString()).toBe(
      "2026-10-25T01:00:00.000Z",
    );
    expect(bucketStart(new Date("2026-10-25T02:45:00Z"), "hour", "Europe/Berlin").toISOString()).toBe(
      "2026-10-25T02:00:00.000Z", // 03:45 CET
    );
  });

  it("creates one bucket per local hour on a 23-hour spring-forward day", () => {
    const period = resolvePeriod({ from: "2026-03-29", to: "2026-03-29", timeZone: "Europe/Berlin", now });
    const buckets = bucketStarts(period.start, period.end, "hour", period.timeZone);
    expect(buckets).toHaveLength(23);
    expect(buckets[0].toISOString()).toBe("2026-03-28T23:00:00.000Z");
    expect(buckets.at(-1)!.toISOString()).toBe("2026-03-29T21:00:00.000Z"); // 23:00 CEST
    // 03:10 CEST (right after the skipped hour) belongs to the 03:00 bucket, not the next day.
    expect(bucketStart(new Date("2026-03-29T01:10:00Z"), "hour", "Europe/Berlin").toISOString()).toBe(
      "2026-03-29T01:00:00.000Z",
    );
    expect(bucketStart(new Date("2026-03-29T21:59:00Z"), "hour", "Europe/Berlin").toISOString()).toBe(
      "2026-03-29T21:00:00.000Z",
    );
  });

  it("keeps half-hour offsets on the local hour", () => {
    expect(bucketStart(new Date("2026-11-21T10:10:00Z"), "hour", "Asia/Kolkata").toISOString()).toBe(
      "2026-11-21T09:30:00.000Z", // 15:40 IST → 15:00 IST
    );
  });

  it("starts the hour bucket cut by a half-hour DST change at the change", () => {
    const zone = "Australia/Lord_Howe";
    const hours = (start: string, end: string) =>
      bucketStarts(new Date(start), new Date(end), "hour", zone).map((date) => date.toISOString());

    // 2026-10-04: clocks jump from 02:00 (+10:30) to 02:30 (+11).
    expect(bucketStart(new Date("2026-10-03T15:45:00Z"), "hour", zone).toISOString()).toBe(
      "2026-10-03T15:30:00.000Z", // 02:45 → 02:30, not 01:30 before the change
    );
    expect(hours("2026-10-03T14:30:00Z", "2026-10-03T16:30:00Z")).toEqual([
      "2026-10-03T14:30:00.000Z", // 01:00
      "2026-10-03T15:30:00.000Z", // 02:30 (30 minutes)
      "2026-10-03T16:00:00.000Z", // 03:00
    ]);

    // 2026-04-05: clocks fall back from 02:00 (+11) to 01:30 (+10:30).
    expect(bucketStart(new Date("2026-04-04T14:45:00Z"), "hour", zone).toISOString()).toBe(
      "2026-04-04T14:00:00.000Z", // first 01:45 → 01:00
    );
    expect(bucketStart(new Date("2026-04-04T15:15:00Z"), "hour", zone).toISOString()).toBe(
      "2026-04-04T15:00:00.000Z", // repeated 01:45 → the repeated 01:30
    );
    expect(hours("2026-04-04T14:00:00Z", "2026-04-04T16:30:00Z")).toEqual([
      "2026-04-04T14:00:00.000Z", // 01:00 (+11, 60 minutes)
      "2026-04-04T15:00:00.000Z", // repeated 01:30 (+10:30, 30 minutes)
      "2026-04-04T15:30:00.000Z", // 02:00
    ]);
  });

  it("reports local weekday (Monday = 0) and hour", () => {
    expect(localWeekdayHour(new Date("2026-11-16T07:00:00Z"), "Asia/Tokyo")).toEqual({ weekday: 0, hour: 16 });
  });
});
