import { NextRequest } from "next/server";

import { GET } from "@/app/api/dashboard/platform-support/route";
import { scopedFeaturePlatforms } from "@/lib/feature-platforms";
import { hasFeature } from "@/lib/features";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { UnauthorizedError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";

jest.mock("@/lib/features", () => ({ hasFeature: jest.fn() }));
jest.mock("@/lib/feature-platforms", () => ({ scopedFeaturePlatforms: jest.fn() }));
jest.mock("@/lib/middleware/auth", () => ({ requireBrowserSession: jest.fn() }));
jest.mock("@/lib/workspaces/connections", () => ({ workspaceConnections: jest.fn() }));
jest.mock("@/lib/social/activity", () => ({
  supportsInbox: (platform: string) =>
    ["x", "bluesky", "instagram", "threads", "facebook", "youtube"].includes(platform),
}));

const status = (query: string) => GET(request(query)).then((response) => response.status);
const request = (query: string) => new NextRequest(`https://app.test/api/dashboard/platform-support?${query}`);

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(requireBrowserSession).mockResolvedValue({ user: { id: "user" } } as never);
  jest.mocked(hasFeature).mockResolvedValue(true);
  jest.mocked(workspaceConnections).mockResolvedValue({ userId: "owner", workspaceId: null } as never);
});

it("splits the platforms granted for the inbox from those coming soon", async () => {
  jest.mocked(scopedFeaturePlatforms).mockResolvedValue(["x", "twitter", "bluesky"]);
  const response = await GET(request("feature=inbox"));
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(await response.json()).toEqual({
    supported: ["x", "bluesky"],
    comingSoon: ["instagram", "threads", "facebook", "youtube", "tiktok"],
  });
  expect(scopedFeaturePlatforms).toHaveBeenCalledWith("SOCIAL_INBOX", "user", "owner");
});

it("marks platforms without an inbox integration as coming soon even when everything is granted", async () => {
  jest.mocked(scopedFeaturePlatforms).mockResolvedValue(undefined);
  const body = await GET(request("feature=inbox")).then((response) => response.json());
  expect(body.comingSoon).toEqual(["tiktok"]);
});

it("covers TikTok analytics when the account is not restricted", async () => {
  jest.mocked(scopedFeaturePlatforms).mockResolvedValue(undefined);
  const body = await GET(request("feature=analytics&workspace=team")).then((response) => response.json());
  expect(body.comingSoon).toEqual([]);
  expect(body.supported).toContain("pinterest");
  expect(workspaceConnections).toHaveBeenCalledWith("user", "team");
});

it("rejects unknown features, missing grants and signed-out requests", async () => {
  expect(await status("feature=feed")).toBe(400);
  jest.mocked(hasFeature).mockResolvedValue(false);
  expect(await status("feature=analytics")).toBe(403);
  jest.mocked(requireBrowserSession).mockRejectedValue(new UnauthorizedError());
  expect(await status("feature=analytics")).toBe(401);
});
