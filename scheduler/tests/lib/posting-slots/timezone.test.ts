import {
  addCalendarDays,
  calendarDateForInstant,
  enumerateDays,
  formatCalendarDate,
  localMinuteKey,
  parseCalendarDate,
  validateTimeZone,
  zonedDateTimeToInstant,
} from "@/lib/posting-slots/timezone";

describe("zonedDateTimeToInstant", () => {
  it("maps Europe/Berlin wall-clock times on both sides of the March DST change", () => {
    // 2026-03-29 is the last Sunday of March: 02:00 CET jumps to 03:00 CEST.
    expect(zonedDateTimeToInstant(parseCalendarDate("2026-03-28"), "09:00", "Europe/Berlin").toISOString()).toBe(
      "2026-03-28T08:00:00.000Z",
    );
    expect(zonedDateTimeToInstant(parseCalendarDate("2026-03-29"), "09:00", "Europe/Berlin").toISOString()).toBe(
      "2026-03-29T07:00:00.000Z",
    );
  });

  it("returns an instant that does not round-trip for a nonexistent wall-clock time", () => {
    const instant = zonedDateTimeToInstant(parseCalendarDate("2026-03-29"), "02:30", "Europe/Berlin");
    expect(localMinuteKey(instant, "Europe/Berlin")).not.toBe("2026-03-29T02:30");
  });

  it("rejects malformed times", () => {
    expect(() => zonedDateTimeToInstant(parseCalendarDate("2026-03-29"), "9:00", "UTC")).toThrow();
  });
});

describe("calendar helpers", () => {
  it("uses the zone's calendar day, not UTC's", () => {
    const instant = new Date("2026-03-28T23:30:00Z");
    expect(formatCalendarDate(calendarDateForInstant(instant, "Europe/Berlin"))).toBe("2026-03-29");
    expect(formatCalendarDate(calendarDateForInstant(instant, "UTC"))).toBe("2026-03-28");
  });

  it("adds days across month ends and enumerates half-open ranges", () => {
    expect(formatCalendarDate(addCalendarDays(parseCalendarDate("2026-01-31"), 1))).toBe("2026-02-01");
    const days = enumerateDays(parseCalendarDate("2026-03-30"), parseCalendarDate("2026-04-02")).map((day) =>
      formatCalendarDate(day),
    );
    expect(days).toEqual(["2026-03-30", "2026-03-31", "2026-04-01"]);
  });

  it("rejects impossible dates and unknown zones", () => {
    expect(() => parseCalendarDate("2026-02-30")).toThrow();
    expect(() => validateTimeZone("Mars/Base")).toThrow("Unsupported timezone");
  });
});
