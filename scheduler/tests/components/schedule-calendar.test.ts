import { createElement } from "react";

import { renderToStaticMarkup } from "react-dom/server";

import { ScheduleCalendar } from "@/components/schedule-calendar";
import { ScheduleCalendarProvider } from "@/components/schedule-calendar-context";
import { PlannerCalendar } from "@/components/workspaces/calendar";
import type { Workspace } from "@/components/workspaces/types";
import { WorkspaceCalendar } from "@/components/workspaces/workspace-calendar";
import { usePostingSlots } from "@/hooks/use-posting-slots";
import { useCalendarPosts } from "@/hooks/use-posts";
import { useScopedPostingSlots } from "@/hooks/use-scheduling";
import {
  buildCalendarEntries,
  computeSlotMarkerSet,
  expandPostInstances,
  scopesWithGeneral,
  toCalendarInstances,
} from "@/lib/calendar-entries";
import { buildDashboardHref, parseCategoryFilter, resolveCategoryFilter } from "@/lib/category-filter";
import { slotOccurrenceKey } from "@/lib/posting-slots/occurrences";
import type { SocialPost } from "@/types";

jest.mock("@/hooks/use-accounts", () => ({
  useAccounts: () => ({
    data: [
      { id: "one", platform: "linkedin" },
      { id: "two", platform: "linkedin" },
      { id: "three", platform: "instagram" },
      { id: "four", platform: "bluesky" },
      { id: "x-user", platform: "x" },
    ],
  }),
}));
jest.mock("@/hooks/use-billing", () => ({ useWorkspaceReadOnly: () => false }));

jest.mock("@/hooks/use-posting-slots", () => ({ usePostingSlots: jest.fn() }));
jest.mock("@/hooks/use-posts", () => ({ useCalendarPosts: jest.fn() }));
const mockHasFeature = jest.fn((_feature: string) => false);
jest.mock("@/hooks/use-features", () => ({
  useFeatures: () => ({ isPending: false, hasFeature: mockHasFeature }),
}));
jest.mock("@/hooks/use-scheduling", () => ({
  ...jest.requireActual("@/hooks/use-scheduling"),
  useScopedPostingSlots: jest.fn(),
}));

beforeEach(() => {
  mockHasFeature.mockReturnValue(false);
  jest.mocked(useScopedPostingSlots).mockReturnValue({ data: undefined, isLoading: false } as never);
});
afterEach(() => jest.useRealTimers());

it("renders a separate post link for every post at the same time in compact and agenda views", () => {
  jest.useFakeTimers().setSystemTime(new Date(2026, 8, 7, 9));
  const scheduledFor = new Date(2026, 8, 7, 12);
  const posts: SocialPost[] = ["scheduled", "failed", "published"].map((status, index) => ({
    id: `post-${index}`,
    message: `Same-time post ${index}`,
    status: status as SocialPost["status"],
    scheduledFor,
    createdAt: new Date(2026, 8, 6),
    accountIds: ["one", "two", "three"],
    media: [],
  }));
  jest.mocked(usePostingSlots).mockReturnValue({ data: [], isLoading: false } as never);
  jest.mocked(useCalendarPosts).mockReturnValue({ data: posts, isLoading: false } as never);

  const html = renderToStaticMarkup(
    createElement(ScheduleCalendarProvider, { children: createElement(ScheduleCalendar) }),
  );

  for (const post of posts) {
    // The week renders both the mobile agenda and the desktop compact calendar.
    expect(html.split(`href="/posts/${post.id}"`)).toHaveLength(3);
    expect(html).toContain(post.message);
  }
  expect(html).not.toContain("more at this time");
  expect(html).not.toContain("+2");
  expect(html).toContain("3 items");
  // One badge per platform per post, in both agenda and compact views.
  expect(html.match(/title="LinkedIn"/g)).toHaveLength(6);
  expect(html.match(/title="Instagram"/g)).toHaveLength(6);
});

it("starts the phone week at today and keeps the earlier days one tap away", () => {
  // Wednesday: Monday and Tuesday are over.
  jest.useFakeTimers().setSystemTime(new Date(2026, 8, 9, 9));
  jest.mocked(usePostingSlots).mockReturnValue({ data: [], isLoading: false } as never);
  jest.mocked(useCalendarPosts).mockReturnValue({
    data: [7, 9].map((day) => ({
      id: `day-${day}`,
      message: `Post on ${day}`,
      status: "scheduled",
      scheduledFor: new Date(2026, 8, day, 12),
      createdAt: new Date(2026, 8, 6),
      accountIds: ["one"],
      media: [],
    })),
    isLoading: false,
  } as never);

  const html = renderToStaticMarkup(
    createElement(ScheduleCalendarProvider, { children: createElement(ScheduleCalendar) }),
  );

  expect(html).toContain("Earlier this week");
  // The desktop week still shows both; only the phone list leaves out the past day.
  expect(html.split('href="/posts/day-7"')).toHaveLength(2);
  expect(html.split('href="/posts/day-9"')).toHaveLength(3);
});

it("uses the series name only for captionless posts in the agenda and compact calendar", () => {
  jest.useFakeTimers().setSystemTime(new Date(2026, 8, 7, 9));
  const posts = [
    { message: " ", seriesName: "USA 2019" },
    { message: "My caption", seriesName: "Hidden series name" },
    { message: "" },
  ].map((post, index) => ({
    ...post,
    id: String(index),
    status: "scheduled",
    scheduledFor: new Date(2026, 8, 7, 12),
    accountIds: ["one"],
    media: [],
  }));
  jest.mocked(usePostingSlots).mockReturnValue({ data: [], isLoading: false } as never);
  jest.mocked(useCalendarPosts).mockReturnValue({ data: posts, isLoading: false } as never);
  const html = renderToStaticMarkup(
    createElement(ScheduleCalendarProvider, { children: createElement(ScheduleCalendar) }),
  );
  for (const label of ["USA 2019", "My caption", "Untitled post"]) {
    expect(html.split(`>${label}<`)).toHaveLength(3);
  }
  expect(html).not.toContain("Hidden series name");
});

it("opens a Threads placeholder in place with a link to the native schedule", () => {
  jest.useFakeTimers().setSystemTime(new Date(2026, 8, 7, 9));
  const url = "https://www.threads.com/@creator/post/Ab12";
  jest.mocked(usePostingSlots).mockReturnValue({ data: [], isLoading: false } as never);
  jest.mocked(useCalendarPosts).mockReturnValue({
    data: [
      {
        id: "marker",
        scheduledFor: new Date(2026, 8, 7, 12),
        message: "Sponsor caption",
        status: "external",
        threadsSchedule: { handle: "creator", url },
      },
    ],
    isLoading: false,
  } as never);
  const html = renderToStaticMarkup(
    createElement(ScheduleCalendarProvider, { children: createElement(ScheduleCalendar) }),
  );
  expect(html).toContain("<details");
  expect(html).toContain("Scheduled in Threads");
  expect(html).toContain("Sponsor caption");
  expect(html).toContain("Threads manages this schedule for @creator");
  expect(html.split(`href="${url}"`)).toHaveLength(3);
  expect(html).not.toContain("/posts/marker");
});

it("renders an external Threads entry in the selected workspace week without an editorial post", () => {
  jest.useFakeTimers().setSystemTime(new Date(2026, 11, 9, 8));
  const workspace = {
    posts: [],
    threadsScheduleMarkers: [
      {
        id: "marker",
        message: "Partner announcement",
        scheduledFor: new Date(2026, 11, 9, 14, 48).toISOString(),
        handle: "creator",
        threadsUrl: "https://www.threads.com/@creator",
      },
    ],
  } as unknown as Workspace;
  const html = renderToStaticMarkup(
    createElement(ScheduleCalendarProvider, {
      children: createElement(PlannerCalendar, { workspace, open: jest.fn() }),
    }),
  );
  expect(html).toContain("Scheduled in Threads");
  expect(html).toContain("Partner announcement");
  expect(html).toContain('href="https://www.threads.com/@creator"');
});

const WEEK_DAYS = [0, 1, 2, 3, 4, 5, 6];
const at = (hour: number, minute = 0) => new Date(2026, 8, 7, hour, minute);
const platformByAccount = new Map([
  ["x1", "x"],
  ["x2", "twitter"],
  ["bs", "bluesky"],
  ["li", "linkedin"],
]);
const dayEntries = (entries: ReturnType<typeof buildCalendarEntries>) => [...entries.values()].flat();

describe("expandPostInstances", () => {
  const base = { id: "post", message: "Hello", status: "scheduled", platforms: ["x", "bluesky", "linkedin"] };

  it("keeps a plain post as one entry with all platforms", () => {
    const result = expandPostInstances(
      { id: "post", status: "scheduled", scheduledFor: at(9) },
      base,
      platformByAccount,
    );
    expect(result).toEqual([{ time: at(9), post: base }]);
  });

  it("splits a staggered post into one entry per distinct minute with only its platforms", () => {
    const result = expandPostInstances(
      {
        id: "post",
        status: "scheduled",
        scheduledFor: at(9),
        accountSchedules: [
          { accountId: "x1", scheduledFor: at(9) },
          { accountId: "x2", scheduledFor: new Date(at(9).getTime() + 30_000) },
          { accountId: "bs", scheduledFor: at(10) },
          { accountId: "li", scheduledFor: "2026-09-08T10:00:00.000Z" },
        ],
      },
      base,
      platformByAccount,
    );
    expect(result).toHaveLength(3);
    expect(result.map((entry) => entry.post.id)).toEqual(["post", "post", "post"]);
    expect(result[0].post.platforms).toEqual(["x"]);
    expect(result[1].post.platforms).toEqual(["bluesky"]);
    expect(result[2].time).toEqual(new Date("2026-09-08T10:00:00.000Z"));
  });

  it("marks entries by the result of their own accounts", () => {
    const [first, second] = expandPostInstances(
      {
        id: "post",
        status: "scheduled",
        accountSchedules: [
          { accountId: "x1", scheduledFor: at(9) },
          { accountId: "bs", scheduledFor: at(10) },
        ],
        accountResults: { x1: { success: true } },
      },
      base,
      platformByAccount,
    );
    expect(first.post.status).toBe("published");
    expect(second.post.status).toBe("scheduled");
  });
});

describe("expandPostInstances terminal failures", () => {
  const base = { id: "post", message: "Hello", status: "scheduled", platforms: ["x", "bluesky", "linkedin"] };
  const accountSchedules = [
    { accountId: "x1", scheduledFor: at(9) },
    { accountId: "bs", scheduledFor: at(10) },
    { accountId: "li", scheduledFor: at(11) },
  ];

  it("keeps accounts awaiting a deferred retry or not yet attempted scheduled", () => {
    const [first, second, third] = expandPostInstances(
      {
        id: "post",
        status: "scheduled",
        accountSchedules,
        accountResults: { x1: { success: true }, bs: { success: false } },
        errorDetails: { retryAccountIds: ["bs"] },
      },
      base,
      platformByAccount,
    );
    expect(first.post.status).toBe("published");
    expect(second.post.status).toBe("scheduled");
    expect(third.post.status).toBe("scheduled");
  });

  it("fails a group with a terminal failure", () => {
    const [, second] = expandPostInstances(
      {
        id: "post",
        status: "scheduled",
        accountSchedules,
        accountResults: { bs: { success: false } },
        errorDetails: { retryAccountIds: ["li"] },
      },
      base,
      platformByAccount,
    );
    expect(second.post.status).toBe("failed");
  });
});

describe("toCalendarInstances", () => {
  it("ignores category and staggering without BIGBANG", () => {
    const item = {
      id: "p",
      message: "m",
      status: "scheduled",
      scheduledFor: at(9),
      accountIds: ["x1", "bs"],
      category: { name: "News", color: "red" },
      accountSchedules: [
        { accountId: "x1", scheduledFor: at(9) },
        { accountId: "bs", scheduledFor: at(11) },
      ],
    };
    const instances = toCalendarInstances(item, platformByAccount, false);
    expect(instances).toHaveLength(1);
    expect(instances[0].post.platforms).toEqual(["x", "bluesky"]);
    expect(instances[0].post.categoryName).toBeUndefined();
    expect(toCalendarInstances(item, platformByAccount, true)).toHaveLength(2);
    expect(toCalendarInstances(item, platformByAccount, true)[0].post.categoryName).toBe("News");
  });
});

describe("computeSlotMarkerSet", () => {
  const accounts = [
    { id: "x1", platform: "x" },
    { id: "x2", platform: "twitter" },
    { id: "bs", platform: "bluesky" },
    { id: "li", platform: "linkedin" },
  ];
  const scopes = [
    { accountId: null, categoryId: null, slots: [{ time: "09:00", weekdays: WEEK_DAYS }] },
    { accountId: "x1", categoryId: null, slots: [{ time: "12:00", weekdays: WEEK_DAYS }] },
    { accountId: null, categoryId: "news", slots: [{ time: "15:00", weekdays: WEEK_DAYS }] },
    { accountId: "bs", categoryId: "news", slots: [{ time: "16:00", weekdays: WEEK_DAYS }] },
  ];

  it("shows general plus every account override without a category filter", () => {
    for (const filter of [null, "none"] as const) {
      const result = computeSlotMarkerSet({ scopes, categoryFilter: filter, accounts });
      expect(result.general.map((slot) => slot.time)).toEqual(["09:00"]);
      expect(result.accounts).toEqual([{ accountId: "x1", platform: "x", slots: scopes[1].slots }]);
    }
  });

  it("resolves the category per connected account", () => {
    const result = computeSlotMarkerSet({ scopes, categoryFilter: "news", accounts });
    // x and linkedin use the category slots, bluesky its category+account override.
    expect(result.general.map((slot) => slot.time)).toEqual(["15:00"]);
    expect(result.accounts).toEqual([{ accountId: "bs", platform: "bluesky", slots: scopes[3].slots }]);
  });

  it("falls back to the account override when the category has no slots", () => {
    const result = computeSlotMarkerSet({
      scopes,
      categoryFilter: "other",
      accounts: [accounts[0], accounts[3]],
    });
    expect(result.general.map((slot) => slot.time)).toEqual(["09:00"]);
    expect(result.accounts).toEqual([{ accountId: "x1", platform: "x", slots: scopes[1].slots }]);
  });

  it("uses the category scope when no accounts are connected", () => {
    const result = computeSlotMarkerSet({ scopes, categoryFilter: "news", accounts: [] });
    expect(result.general.map((slot) => slot.time)).toEqual(["15:00"]);
  });

  it("adds the general scope when the server only sent plain slots", () => {
    const slots = [{ time: "08:00", weekdays: [1] }];
    expect(scopesWithGeneral(slots, [])).toEqual([{ accountId: null, categoryId: null, slots }]);
    expect(scopesWithGeneral(slots, scopes)).toBe(scopes);
  });
});

describe("buildCalendarEntries", () => {
  const range = { rangeStart: new Date(2026, 8, 7), rangeEnd: new Date(2026, 8, 8) };
  const post = (id: string, platforms: string[], accountIds: string[] = []) => ({
    id,
    message: id,
    status: "scheduled",
    platforms,
    accountIds,
  });

  it("fills a general slot with any entry at that minute", () => {
    const entries = dayEntries(
      buildCalendarEntries({
        instances: [{ time: at(9), post: post("a", ["x"]) }],
        markers: { general: [{ time: "09:00", weekdays: WEEK_DAYS }], accounts: [] },
        ...range,
      }),
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ isSlot: true, key: slotOccurrenceKey(at(9)) });
    expect(entries[0].posts).toHaveLength(1);
  });

  it("fills an account slot only with an entry for that account at that minute", () => {
    const markers = {
      general: [],
      accounts: [{ accountId: "bs", platform: "bluesky", slots: [{ time: "09:00", weekdays: WEEK_DAYS }] }],
    };
    const other = dayEntries(
      buildCalendarEntries({
        instances: [{ time: at(9), post: post("a", ["x"], ["x1"]) }],
        markers,
        ...range,
      }),
    );
    const open = other.find((entry) => entry.posts.length === 0);
    expect(open).toMatchObject({ isSlot: true, slotPlatforms: ["bluesky"], slotKey: slotOccurrenceKey(at(9)) });
    expect(open?.key).not.toBe(slotOccurrenceKey(at(9)));

    const filled = dayEntries(
      buildCalendarEntries({
        instances: [{ time: at(9), post: post("a", ["x", "bluesky"], ["x1", "bs"]) }],
        markers,
        ...range,
      }),
    );
    expect(filled).toHaveLength(1);
    expect(filled[0].isSlot).toBe(true);

    const wrongMinute = dayEntries(
      buildCalendarEntries({
        instances: [{ time: at(9, 5), post: post("a", ["bluesky"], ["bs"]) }],
        markers,
        ...range,
      }),
    );
    expect(wrongMinute.filter((entry) => entry.slotPlatforms)).toHaveLength(1);
  });

  it("groups platforms sharing a minute into one open marker and skips it under an open general slot", () => {
    const slots = [{ time: "09:00", weekdays: WEEK_DAYS }];
    const platformsOnly = dayEntries(
      buildCalendarEntries({
        instances: [],
        markers: {
          general: [],
          accounts: [
            { accountId: "x1", platform: "x", slots },
            { accountId: "bs", platform: "bluesky", slots },
          ],
        },
        ...range,
      }),
    );
    expect(platformsOnly).toHaveLength(1);
    expect(platformsOnly[0].slotPlatforms).toEqual(["x", "bluesky"]);

    const withGeneral = dayEntries(
      buildCalendarEntries({
        instances: [],
        markers: { general: slots, accounts: [{ accountId: "x1", platform: "x", slots }] },
        ...range,
      }),
    );
    expect(withGeneral).toHaveLength(1);
    expect(withGeneral[0].slotPlatforms).toBeUndefined();
  });

  it("places staggered entries at their own times and fills slots per entry time", () => {
    const instances = expandPostInstances(
      {
        id: "s",
        status: "scheduled",
        accountSchedules: [
          { accountId: "x1", scheduledFor: at(9) },
          { accountId: "bs", scheduledFor: at(11) },
        ],
      },
      post("s", ["x", "bluesky"]),
      platformByAccount,
    );
    const entries = dayEntries(
      buildCalendarEntries({
        instances,
        markers: {
          general: [
            { time: "09:00", weekdays: WEEK_DAYS },
            { time: "10:00", weekdays: WEEK_DAYS },
          ],
          accounts: [],
        },
        ...range,
      }),
    );
    expect(entries.map((entry) => [slotOccurrenceKey(entry.time), entry.posts.length])).toEqual([
      ["2026-09-07T09:00", 1],
      ["2026-09-07T10:00", 0],
      ["2026-09-07T11:00", 1],
    ]);
    expect(entries[2].isSlot).toBe(false);
  });
});

describe("category filter URL handling", () => {
  it("parses and resolves the param", () => {
    expect(parseCategoryFilter(null)).toBeNull();
    expect(parseCategoryFilter("  ")).toBeNull();
    expect(parseCategoryFilter(" abc ")).toBe("abc");
    expect(parseCategoryFilter("x".repeat(101))).toBeNull();
    expect(resolveCategoryFilter("abc", undefined)).toBe("abc");
    expect(resolveCategoryFilter("abc", [{ id: "abc" }])).toBe("abc");
    expect(resolveCategoryFilter("gone", [{ id: "abc" }])).toBeNull();
    expect(resolveCategoryFilter("none", [])).toBe("none");
  });

  it("changes tab and category while keeping other params", () => {
    const current = new URLSearchParams("tab=scheduled&workspace=w1&category=a");
    expect(buildDashboardHref(current, { category: "none" })).toBe("/?tab=scheduled&workspace=w1&category=none");
    expect(buildDashboardHref(current, { category: null })).toBe("/?tab=scheduled&workspace=w1");
    expect(buildDashboardHref(current, { tab: "failed" })).toBe("/?tab=failed&workspace=w1&category=a");
    expect(buildDashboardHref(new URLSearchParams(), { tab: "drafts" })).toBe("/?tab=drafts");
  });
});

describe("BIGBANG calendar rendering", () => {
  const scopes = [
    { accountId: null, categoryId: null, slots: [{ time: "14:00", weekdays: WEEK_DAYS }] },
    { accountId: "four", categoryId: null, slots: [{ time: "16:00", weekdays: WEEK_DAYS }] },
  ];

  it("splits a staggered post per time with category dots and platform slot badges", () => {
    jest.useFakeTimers().setSystemTime(new Date(2026, 8, 7, 9));
    mockHasFeature.mockReturnValue(true);
    jest.mocked(usePostingSlots).mockReturnValue({ data: [], isLoading: false } as never);
    jest.mocked(useScopedPostingSlots).mockReturnValue({
      data: { slots: scopes[0].slots, scopes },
      isLoading: false,
    } as never);
    jest.mocked(useCalendarPosts).mockReturnValue({
      data: [
        {
          id: "stagger",
          message: "Staggered launch",
          status: "scheduled",
          scheduledFor: at(12),
          createdAt: new Date(2026, 8, 6),
          accountIds: ["one", "three"],
          media: [],
          category: { id: "c", name: "Launches", color: "red" },
          accountSchedules: [
            { accountId: "one", scheduledFor: at(12) },
            { accountId: "three", scheduledFor: at(13) },
          ],
        },
      ],
      isLoading: false,
    } as never);

    const html = renderToStaticMarkup(
      createElement(ScheduleCalendarProvider, { children: createElement(ScheduleCalendar, { category: "c" }) }),
    );
    expect(jest.mocked(useCalendarPosts).mock.calls.at(-1)![2]).toBe("c");
    // Two entries (mobile agenda + desktop grid each) linking to the same post.
    expect(html.split('href="/posts/stagger"')).toHaveLength(5);
    expect(html).toContain("Launches");
    expect(html).toContain("background-color:#ef4444");
    // General slot 14:00 plus the Bluesky slot 16:00 as an open marker.
    // With a category filter the links carry the category; platform markers also their platform.
    expect(html).toContain("slot=2026-09-07T14:00&amp;category=c");
    expect(html).not.toContain("slot=2026-09-07T14:00&amp;category=c&amp;platforms");
    expect(html).toContain("slot=2026-09-07T16:00&amp;category=c&amp;accounts=four");
    // One scoped request only: the legacy slots request is switched off.
    expect(jest.mocked(usePostingSlots).mock.calls.at(-1)![0]).toBe(false);
    expect(html.match(/title="Bluesky"/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it("does not use scoped slots or the category without the feature", () => {
    jest.useFakeTimers().setSystemTime(new Date(2026, 8, 7, 9));
    jest.mocked(usePostingSlots).mockReturnValue({ data: [], isLoading: false } as never);
    jest.mocked(useCalendarPosts).mockReturnValue({ data: [], isLoading: false } as never);
    renderToStaticMarkup(
      createElement(ScheduleCalendarProvider, { children: createElement(ScheduleCalendar, { category: "c" }) }),
    );
    expect(jest.mocked(useCalendarPosts).mock.calls.at(-1)![2]).toBeNull();
    expect(jest.mocked(useScopedPostingSlots).mock.calls.at(-1)![1]).toBe(false);
    expect(jest.mocked(usePostingSlots).mock.calls.at(-1)![0]).toBe(true);
  });

  it("shows workspace slots in the team calendar and fills them by minute and platform", () => {
    jest.useFakeTimers().setSystemTime(new Date(2026, 11, 9, 8));
    mockHasFeature.mockReturnValue(true);
    jest.mocked(useScopedPostingSlots).mockReturnValue({
      data: {
        slots: [{ time: "10:00", weekdays: WEEK_DAYS }],
        scopes: [
          { accountId: null, categoryId: null, slots: [{ time: "10:00", weekdays: WEEK_DAYS }] },
          { accountId: "four", categoryId: null, slots: [{ time: "10:00", weekdays: WEEK_DAYS }] },
          { accountId: "x-user", categoryId: null, slots: [{ time: "11:00", weekdays: WEEK_DAYS }] },
        ],
      },
      isLoading: false,
    } as never);
    const workspace = {
      id: "w1",
      states: [],
      threadsScheduleMarkers: [],
      posts: [
        {
          id: "tp",
          title: "Planned team post",
          plannedAt: new Date(2026, 11, 9, 11).toISOString(),
          stateId: "none",
          variants: [{ platform: "x" }],
        },
      ],
    } as unknown as Workspace;
    const render = (create?: () => void) =>
      renderToStaticMarkup(
        createElement(ScheduleCalendarProvider, {
          children: createElement(WorkspaceCalendar, { workspace, open: jest.fn(), create }),
        }),
      );
    const html = render(jest.fn());
    expect(jest.mocked(useScopedPostingSlots).mock.calls.at(-1)![0]).toBe("w1");
    expect(html).toContain("Planned team post");
    // Upcoming days only (Dec 9-13): the 10:00 general slot on five days, and the
    // 11:00 X slot on four, because the planned X variant fills it on the 9th.
    expect(html.match(/Open posting slot/g)).toHaveLength(5 + 4);
    // Viewers cannot create posts, so no markers.
    expect(render()).not.toContain("Open posting slot");
  });
});
