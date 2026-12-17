import { createElement } from "react";

import { renderToStaticMarkup } from "react-dom/server";

import { ScheduleCalendar } from "@/components/schedule-calendar";
import { ScheduleCalendarProvider } from "@/components/schedule-calendar-context";
import { PlannerCalendar } from "@/components/workspaces/calendar";
import type { Workspace } from "@/components/workspaces/types";
import { usePostingSlots } from "@/hooks/use-posting-slots";
import { useCalendarPosts } from "@/hooks/use-posts";
import type { SocialPost } from "@/types";

jest.mock("@/hooks/use-accounts", () => ({
  useAccounts: () => ({
    data: [
      { id: "one", platform: "linkedin" },
      { id: "two", platform: "linkedin" },
      { id: "three", platform: "instagram" },
    ],
  }),
}));
jest.mock("@/hooks/use-billing", () => ({ useWorkspaceReadOnly: () => false }));

jest.mock("@/hooks/use-posting-slots", () => ({ usePostingSlots: jest.fn() }));
jest.mock("@/hooks/use-posts", () => ({ useCalendarPosts: jest.fn() }));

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
