import { NextRequest } from "next/server";

import { POST } from "@/app/api/v1/accounts/[id]/native-posts/scan/route";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { importNativePosts, requireTrackableAccount } from "@/lib/native-posts/import";
import { ApiError, ForbiddenError, NotFoundError, UnauthorizedError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";

jest.mock("@/lib/middleware/auth", () => ({
  requireBrowserSession: jest.fn(async () => ({ user: { id: "viewer" } })),
}));
jest.mock("@/lib/native-posts/import", () => ({ importNativePosts: jest.fn(), requireTrackableAccount: jest.fn() }));
jest.mock("@/lib/workspaces/connections", () => ({
  workspaceConnections: jest.fn(async () => ({ userId: "owner", workspaceId: "team", canManage: true })),
}));

const route = "https://example.test/api/v1/accounts/acct/native-posts/scan?workspace=team";
function scan(body?: string) {
  return POST(new NextRequest(route, { method: "POST", body }), { params: Promise.resolve({ id: "acct" }) });
}

beforeEach(() => {
  jest.clearAllMocks();
});

it("uses the browser and the server-resolved workspace owner, and always requests a manual scan", async () => {
  const result = { imported: 2, hasMore: true };
  jest.mocked(importNativePosts).mockResolvedValue(result);
  const response = await scan("");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(result);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(requireBrowserSession).toHaveBeenCalledTimes(1);
  expect(workspaceConnections).toHaveBeenCalledWith("viewer", "team", true);
  expect(importNativePosts).toHaveBeenCalledWith("owner", "team", "acct", "manual");
});

it("rejects a caller without a browser session, a non-owner, and caller-supplied scan parameters", async () => {
  jest.mocked(requireBrowserSession).mockRejectedValueOnce(new UnauthorizedError());
  const unauthorized = await scan();
  expect(unauthorized.status).toBe(401);
  jest.mocked(workspaceConnections).mockRejectedValueOnce(new ForbiddenError());
  const member = await scan();
  expect(member.status).toBe(403);
  const invalid = await scan(JSON.stringify({ mode: "scheduled", userId: "other" }));
  expect(invalid.status).toBe(400);
  expect(importNativePosts).not.toHaveBeenCalled();
});

it.each([400, 403, 404, 409, 429])("preserves the service's %i scan failure and message", async (status) => {
  const message = "Scan unavailable";
  jest.mocked(importNativePosts).mockRejectedValueOnce(new ApiError(message, status));
  const response = await scan();
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ error: message });
});

it("answers like a missing route when the viewer or owner lacks advanced engagement", async () => {
  jest.mocked(requireTrackableAccount).mockRejectedValueOnce(new NotFoundError());
  const response = await scan(JSON.stringify({ anything: true }));
  expect(requireTrackableAccount).toHaveBeenCalledWith("owner", "viewer", "team", "acct");
  expect(response.status).toBe(404);
  expect(await response.json()).toMatchObject({ error: "Resource not found" });
  expect(importNativePosts).not.toHaveBeenCalled();
});
