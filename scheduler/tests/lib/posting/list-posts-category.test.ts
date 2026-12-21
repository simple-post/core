import { NextRequest } from "next/server";

import { GET as getCalendar } from "@/app/api/v1/posts/calendar/route";
import { PostsModel } from "@/lib/db";
import { hasFeature } from "@/lib/features";
import { requireReadAuth } from "@/lib/middleware/auth";
import { analyticsRequestSession } from "@/lib/post-analytics/http/request-session";
import { listPosts } from "@/lib/posting/list-posts-http";

jest.mock("@/lib/features", () => ({ hasFeature: jest.fn() }));
jest.mock("@/lib/db", () => ({ PostsModel: jest.fn() }));
jest.mock("@/lib/middleware/auth", () => ({ requireReadAuth: jest.fn() }));
jest.mock("@/lib/post-analytics/http/request-session", () => ({ analyticsRequestSession: jest.fn() }));
jest.mock("@/lib/threads-schedule-markers", () => ({ listThreadsScheduleMarkers: jest.fn(async () => []) }));
jest.mock("@/lib/youtube/api-access", () => ({
  externalPostListFilter: jest.fn(),
  isExternalRestSession: jest.fn(() => false),
}));

const page = { data: [], pagination: { page: 1, limit: 25, total: 0 } };
let repository: Record<string, jest.Mock>;

beforeEach(() => {
  jest.clearAllMocks();
  repository = {
    getScheduledPosts: jest.fn(async () => page),
    getPostCounts: jest.fn(async () => ({ counts: {}, latestFailedAt: null })),
    getPostsBetween: jest.fn(async () => []),
  };
  jest.mocked(PostsModel).mockImplementation(() => repository as never);
  jest.mocked(analyticsRequestSession).mockResolvedValue({ user: { id: "u1" } } as never);
  jest.mocked(requireReadAuth).mockResolvedValue({ user: { id: "u1" } } as never);
});

const list = (query: string) => listPosts(new NextRequest(`https://app.test/api/v1/posts?${query}`), false);
const calendar = (query: string) =>
  getCalendar(
    new NextRequest(`https://app.test/api/v1/posts/calendar?from=2026-09-01T00:00:00Z&to=2026-09-08T00:00:00Z${query}`),
  );

describe("category filter", () => {
  it("applies to lists, counts and the calendar for BIGBANG users", async () => {
    jest.mocked(hasFeature).mockResolvedValue(true);
    await list("type=scheduled&category=c1");
    expect(repository.getScheduledPosts).toHaveBeenCalledWith({ page: 1, limit: 25, category: "c1" });
    await list("type=counts&category=none");
    expect(repository.getPostCounts).toHaveBeenCalledWith({ category: "none" });
    await calendar("&category=c1");
    expect(repository.getPostsBetween).toHaveBeenCalledWith(expect.any(Date), expect.any(Date), { category: "c1" });
  });

  it("is ignored without BIGBANG, so responses and queries are unchanged", async () => {
    jest.mocked(hasFeature).mockResolvedValue(false);
    await list("type=scheduled&category=c1");
    expect(repository.getScheduledPosts).toHaveBeenCalledWith({ page: 1, limit: 25 });
    await list("type=counts&category=c1");
    expect(repository.getPostCounts).toHaveBeenCalledWith({});
    await calendar("&category=c1");
    expect(repository.getPostsBetween).toHaveBeenCalledWith(expect.any(Date), expect.any(Date), {});
  });

  it("does not even look up the feature when no category is requested", async () => {
    await list("type=scheduled");
    await calendar("");
    expect(hasFeature).not.toHaveBeenCalled();
  });
});
