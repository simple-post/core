import { createElement } from "react";

import { renderToStaticMarkup } from "react-dom/server";

import { BigBangSchedulePicker } from "@/components/scheduling/bigbang-schedule-picker";
import type { SchedulingState } from "@/components/scheduling/use-scheduling-state";
import { useNextSlots } from "@/hooks/use-scheduling";

jest.mock("@/hooks/use-scheduling", () => ({ useNextSlots: jest.fn() }));

const scheduling: SchedulingState = {
  enabled: true,
  categoryId: "news",
  setCategoryId: jest.fn(),
  perPlatform: false,
  setPerPlatform: jest.fn(),
  platformTimes: {},
  setPlatformTimes: jest.fn(),
  lockedAccountIds: new Set<string>(),
  original: null,
  reset: jest.fn(),
};

function render(accounts: { id: string; platform: string }[], overrides: Partial<SchedulingState> = {}) {
  return renderToStaticMarkup(
    createElement(BigBangSchedulePicker, {
      scheduledDate: "2027-01-04",
      scheduledTime: "13:00",
      onScheduledDateChange: jest.fn(),
      onScheduledTimeChange: jest.fn(),
      accounts,
      scheduling: { ...scheduling, ...overrides },
    }),
  );
}

describe("BigBangSchedulePicker", () => {
  it("asks the server for the next slot of the selected accounts and category", () => {
    jest.mocked(useNextSlots).mockReturnValue({ data: undefined, error: null, isFetching: true } as never);
    render([{ id: "x1", platform: "x" }]);
    expect(useNextSlots).toHaveBeenCalledWith({
      accountIds: ["x1"],
      categoryId: "news",
      workspaceId: null,
      excludePostId: undefined,
    });
  });

  it("shows one time when every platform shares the next slot", () => {
    const at = new Date(2027, 0, 4, 13).toISOString();
    jest.mocked(useNextSlots).mockReturnValue({
      data: {
        platforms: [
          { platform: "x", scheduledFor: at },
          { platform: "bluesky", scheduledFor: at },
        ],
      },
      error: null,
      isFetching: false,
    } as never);
    const html = render([
      { id: "x1", platform: "x" },
      { id: "bs1", platform: "bluesky" },
    ]);
    expect(html).toContain("Schedule for next slot");
    expect(html.split("</button>")[0]).not.toContain("Bluesky ·");
    expect(html).toContain("Bluesky ·");
  });

  it("lists each platform when the next slots differ and offers per-platform times", () => {
    jest.mocked(useNextSlots).mockReturnValue({
      data: {
        platforms: [
          { platform: "x", scheduledFor: new Date(2027, 0, 4, 13).toISOString() },
          { platform: "bluesky", scheduledFor: new Date(2027, 0, 4, 14).toISOString() },
        ],
      },
      error: null,
      isFetching: false,
    } as never);
    const html = render([
      { id: "x1", platform: "x" },
      { id: "bs1", platform: "bluesky" },
    ]);
    expect(html).toContain("X (Twitter) · ");
    expect(html).toContain("Bluesky · ");
    expect(html).toContain("Different time per platform");
  });

  it("hides the per-platform toggle for a single platform and shows a per-platform field per platform otherwise", () => {
    jest.mocked(useNextSlots).mockReturnValue({ data: undefined, error: null, isFetching: false } as never);
    expect(render([{ id: "x1", platform: "x" }])).not.toContain("Different time per platform");
    const html = render(
      [
        { id: "x1", platform: "x" },
        { id: "bs1", platform: "bluesky" },
      ],
      { perPlatform: true, platformTimes: { x: "2027-01-04T13:00", bluesky: "2027-01-04T14:00" } },
    );
    expect(html).toContain("Bluesky");
    expect(html).toContain("X (Twitter)");
  });

  it("shows accounts that already published as read-only and only schedules the rest", () => {
    jest.mocked(useNextSlots).mockReturnValue({ data: undefined, error: null, isFetching: false } as never);
    const html = render(
      [
        { id: "x1", platform: "x" },
        { id: "bs1", platform: "bluesky" },
        { id: "li1", platform: "linkedin" },
      ],
      {
        lockedAccountIds: new Set(["x1"]),
        perPlatform: true,
        platformTimes: { bluesky: "2027-01-04T14:00", linkedin: "2027-01-04T15:00" },
      },
    );
    expect(html).toContain("Published");
    expect(useNextSlots).toHaveBeenLastCalledWith(expect.objectContaining({ accountIds: ["bs1", "li1"] }));
    // Only the platforms that can still change get a time field.
    expect(html.match(/Different time per platform/g)).toHaveLength(1);
    expect(html).not.toContain("alert");
  });
});
