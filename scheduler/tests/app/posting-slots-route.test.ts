import { NextRequest } from "next/server";

import { PATCH as patchCategory } from "@/app/api/v1/categories/[id]/route";
import { GET as getCategories, POST as postCategory } from "@/app/api/v1/categories/route";
import { GET as getNext } from "@/app/api/v1/posting-slots/next/route";
import { GET, PUT } from "@/app/api/v1/posting-slots/route";
import { createCategory, listCategories, updateCategory } from "@/lib/categories/service";
import { hasFeature } from "@/lib/features";
import { requireAuth, requireBrowserSession, requireReadAuth } from "@/lib/middleware/auth";
import { computeNextSlotTimes, resolveSchedulingTimeZone } from "@/lib/posting-slots/next-slot";
import {
  getUserPostingSlots,
  listPostingSlotScopes,
  replaceScopedPostingSlots,
  updateUserPostingSlots,
} from "@/lib/posting-slots/settings";

jest.mock("@/lib/features", () => ({ hasFeature: jest.fn() }));
jest.mock("@/lib/middleware/auth", () => ({
  requireAuth: jest.fn(),
  requireReadAuth: jest.fn(),
  requireBrowserSession: jest.fn(),
}));
jest.mock("@/lib/posting-slots/settings", () => ({
  ...jest.requireActual("@/lib/posting-slots/settings"),
  getUserPostingSlots: jest.fn(),
  updateUserPostingSlots: jest.fn(),
  listPostingSlotScopes: jest.fn(),
  replaceScopedPostingSlots: jest.fn(),
}));
jest.mock("@/lib/posting-slots/next-slot", () => ({
  computeNextSlotTimes: jest.fn(),
  resolveSchedulingTimeZone: jest.fn(),
}));
jest.mock("@/lib/categories/service", () => ({
  getCategoryWorkspaceId: jest.fn(),
  listCategories: jest.fn(),
  createCategory: jest.fn(),
  updateCategory: jest.fn(),
  deleteCategory: jest.fn(),
}));

const slots = [{ time: "09:00", weekdays: [1] }];
const url = (path: string) => `https://app.test${path}`;
const json = (path: string, method: string, body: unknown) =>
  new NextRequest(url(path), {
    method,
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });

function setBigBang(enabled: boolean) {
  jest.mocked(hasFeature).mockResolvedValue(enabled);
}

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(requireBrowserSession).mockResolvedValue({ user: { id: "u1" } } as never);
  jest.mocked(requireReadAuth).mockResolvedValue({ user: { id: "u1" } } as never);
  jest.mocked(requireAuth).mockResolvedValue({ user: { id: "u1" } } as never);
  jest.mocked(resolveSchedulingTimeZone).mockImplementation(async (_user, zone) => zone || "UTC");
  jest.mocked(getUserPostingSlots).mockResolvedValue(slots);
  jest.mocked(updateUserPostingSlots).mockResolvedValue(slots);
});

describe("GET /api/v1/posting-slots", () => {
  it("returns exactly the legacy shape for users without BIGBANG", async () => {
    setBigBang(false);
    const response = await GET(new NextRequest(url("/api/v1/posting-slots")));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ slots });
    expect(listPostingSlotScopes).not.toHaveBeenCalled();
  });

  it("adds scopes for BIGBANG users, keeping `slots` as the general scope", async () => {
    setBigBang(true);
    jest.mocked(listPostingSlotScopes).mockResolvedValue([
      { accountId: null, categoryId: null, slots },
      { accountId: "bluesky", categoryId: null, slots: [{ time: "10:00", weekdays: [2] }] },
    ]);
    const response = await GET(new NextRequest(url("/api/v1/posting-slots")));
    const body = await response.json();
    expect(body.slots).toEqual(slots);
    expect(body.scopes).toHaveLength(2);
    expect(listPostingSlotScopes).toHaveBeenCalledWith("u1", null, false);
  });

  it("requires BIGBANG for ?workspace=", async () => {
    setBigBang(false);
    const denied = await GET(new NextRequest(url("/api/v1/posting-slots?workspace=w1")));
    expect(denied.status).toBe(403);
    expect(listPostingSlotScopes).not.toHaveBeenCalled();

    setBigBang(true);
    jest.mocked(listPostingSlotScopes).mockResolvedValue([]);
    const allowed = await GET(new NextRequest(url("/api/v1/posting-slots?workspace=w1")));
    expect(await allowed.json()).toEqual({ slots: [], scopes: [] });
    expect(listPostingSlotScopes).toHaveBeenCalledWith("u1", "w1", false);
  });
});

describe("PUT /api/v1/posting-slots", () => {
  it("keeps the legacy body and response working for users without BIGBANG", async () => {
    setBigBang(false);
    const response = await PUT(json("/api/v1/posting-slots", "PUT", { slots }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ slots });
    expect(updateUserPostingSlots).toHaveBeenCalledWith("u1", slots);
    expect(replaceScopedPostingSlots).not.toHaveBeenCalled();
  });

  it.each([
    ["accountId", { slots, accountId: "bluesky" }, "/api/v1/posting-slots"],
    ["categoryId", { slots, categoryId: "c1" }, "/api/v1/posting-slots"],
    ["workspace", { slots }, "/api/v1/posting-slots?workspace=w1"],
  ])("returns 403 for non-BIGBANG users sending %s", async (_name, body, path) => {
    setBigBang(false);
    const response = await PUT(json(path, "PUT", body));
    expect(response.status).toBe(403);
    expect(updateUserPostingSlots).not.toHaveBeenCalled();
    expect(replaceScopedPostingSlots).not.toHaveBeenCalled();
  });

  it("replaces only the requested scope for BIGBANG users", async () => {
    setBigBang(true);
    jest.mocked(replaceScopedPostingSlots).mockResolvedValue(slots);
    const response = await PUT(json("/api/v1/posting-slots?workspace=w1", "PUT", { slots, accountId: "bluesky" }));
    expect(await response.json()).toEqual({ slots, accountId: "bluesky", categoryId: null });
    expect(replaceScopedPostingSlots).toHaveBeenCalledWith("u1", {
      workspaceId: "w1",
      accountId: "bluesky",
      categoryId: null,
      slots,
    });
  });

  it("still validates the slot list", async () => {
    setBigBang(false);
    const response = await PUT(json("/api/v1/posting-slots", "PUT", { slots: [{ time: "25:00", weekdays: [1] }] }));
    expect(response.status).toBe(400);
  });
});

describe("GET /api/v1/posting-slots/next", () => {
  it("returns 403 without BIGBANG", async () => {
    setBigBang(false);
    const response = await getNext(new NextRequest(url("/api/v1/posting-slots/next?accountIds=a")));
    expect(response.status).toBe(403);
    expect(computeNextSlotTimes).not.toHaveBeenCalled();
  });

  it("requests one common slot for a workspace review", async () => {
    setBigBang(true);
    jest.mocked(computeNextSlotTimes).mockResolvedValue([]);
    const response = await getNext(
      new NextRequest(url("/api/v1/posting-slots/next?accountIds=a,b&workspace=w1&sharedTime=1")),
    );
    expect(response.status).toBe(200);
    expect(computeNextSlotTimes).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: "w1", sharedTime: true }));
  });

  it("returns per-account and per-platform times", async () => {
    setBigBang(true);
    jest.mocked(computeNextSlotTimes).mockResolvedValue([
      { accountId: "a", platform: "x", scheduledFor: new Date("2026-06-02T09:00:00Z"), source: "general" },
      { accountId: "b", platform: "x", scheduledFor: new Date("2026-06-02T09:00:00Z"), source: "general" },
      { accountId: "c", platform: "bluesky", scheduledFor: new Date("2026-06-02T11:00:00Z"), source: "account" },
    ]);
    const response = await getNext(
      new NextRequest(
        url(
          "/api/v1/posting-slots/next?accountIds=a,b&accountIds=c&categoryId=c1&timeZone=Europe/Berlin&excludePostId=p1",
        ),
      ),
    );
    const body = await response.json();
    expect(body.timeZone).toBe("Europe/Berlin");
    expect(body.staggered).toBe(true);
    expect(body.platforms).toEqual([
      { platform: "x", scheduledFor: "2026-06-02T09:00:00.000Z", source: "general" },
      { platform: "bluesky", scheduledFor: "2026-06-02T11:00:00.000Z", source: "account" },
    ]);
    expect(body.accounts).toHaveLength(3);
    expect(computeNextSlotTimes).toHaveBeenCalledWith({
      userId: "u1",
      workspaceId: null,
      categoryId: "c1",
      accountIds: ["a", "b", "c"],
      timeZone: "Europe/Berlin",
      sharedTime: false,
      excludePostId: "p1",
    });
  });
});

describe("/api/v1/categories", () => {
  it("is 403 for users without BIGBANG on every method", async () => {
    setBigBang(false);
    const listed = await getCategories(new NextRequest(url("/api/v1/categories")));
    const posted = await postCategory(json("/api/v1/categories", "POST", { name: "A" }));
    expect(listed.status).toBe(403);
    expect(posted.status).toBe(403);
    const patch = await patchCategory(json("/api/v1/categories/c1", "PATCH", { name: "B" }), {
      params: Promise.resolve({ id: "c1" }),
    });
    expect(patch.status).toBe(403);
    expect(listCategories).not.toHaveBeenCalled();
    expect(createCategory).not.toHaveBeenCalled();
    expect(updateCategory).not.toHaveBeenCalled();
  });

  it("lists, creates and updates for BIGBANG users", async () => {
    setBigBang(true);
    jest
      .mocked(listCategories)
      .mockResolvedValue([{ id: "c1", name: "News", color: "blue", position: 0, paused: false, shuffle: false }]);
    const list = await getCategories(new NextRequest(url("/api/v1/categories?workspace=w1")));
    expect(await list.json()).toEqual({
      categories: [{ id: "c1", name: "News", color: "blue", position: 0, paused: false, shuffle: false }],
    });
    expect(listCategories).toHaveBeenCalledWith("u1", "w1", { includePostCounts: true });

    jest
      .mocked(createCategory)
      .mockResolvedValue({ id: "c2", name: "A", color: "slate", position: 1, paused: false, shuffle: false });
    const created = await postCategory(json("/api/v1/categories", "POST", { name: "A" }));
    expect(created.status).toBe(201);
    expect(createCategory).toHaveBeenCalledWith("u1", null, { name: "A" });

    jest
      .mocked(updateCategory)
      .mockResolvedValue({ id: "c2", name: "B", color: "slate", position: 1, paused: false, shuffle: false });
    const patched = await patchCategory(json("/api/v1/categories/c2", "PATCH", { name: "B" }), {
      params: Promise.resolve({ id: "c2" }),
    });
    const patchedBody = await patched.json();
    expect(patchedBody.category.name).toBe("B");
  });
});
