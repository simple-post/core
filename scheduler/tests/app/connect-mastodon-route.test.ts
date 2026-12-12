import { NextRequest } from "next/server";

import { verifyMastodonAccount } from "@simple-post/sdk";

import { POST } from "@/app/api/connect/mastodon/route";
import { createConnectionHandoff } from "@/lib/accounts/assistant-handoff";
import { isSocialPlatformEnabled } from "@/lib/config";
import { requireAuth } from "@/lib/middleware/auth";
import { upsertConnectedAccount } from "@/lib/oauth/upsert";

jest.mock("@/lib/middleware/auth", () => ({ requireAuth: jest.fn() }));
jest.mock("@/lib/oauth/upsert", () => ({ upsertConnectedAccount: jest.fn() }));
jest.mock("@/lib/analytics/events", () => ({ recordFunnelEvent: jest.fn(), measurementFailure: jest.fn() }));
jest.mock("@/lib/config", () => ({ ...jest.requireActual("@/lib/config"), isSocialPlatformEnabled: jest.fn() }));
jest.mock("@simple-post/sdk", () => ({ ...jest.requireActual("@simple-post/sdk"), verifyMastodonAccount: jest.fn() }));

const instanceUrl = "https://social.example";
const profile = {
  instanceUrl,
  platformAccountId: instanceUrl + "#9",
  username: "ada@social.example",
  displayName: "Ada",
  followers: 0,
  following: 0,
  posts: 0,
  profilePicture: undefined,
};
const request = (handoffToken?: string) =>
  new NextRequest("https://simplepost.example/api/connect/mastodon", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ instanceUrl, accessToken: "example-token", handoffToken }),
  });

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(requireAuth).mockResolvedValue({ user: { id: "user-1" } } as Awaited<ReturnType<typeof requireAuth>>);
  jest.mocked(isSocialPlatformEnabled).mockReturnValue(true);
  jest.mocked(verifyMastodonAccount).mockResolvedValue(profile);
});

it("stores the server separately from the token after checking a manual connection", async () => {
  const response = await POST(request(createConnectionHandoff("user-1", "mastodon")));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ success: true });
  expect(upsertConnectedAccount).toHaveBeenCalledWith(
    expect.objectContaining({
      userId: "user-1",
      platform: "mastodon",
      platformAccountId: profile.platformAccountId,
      username: profile.username,
      accessToken: "example-token",
      tokenMetadata: { instanceUrl },
    }),
  );
});
it("blocks disabled connections and cross-user handoffs before provider calls", async () => {
  const mismatch = await POST(request(createConnectionHandoff("user-2", "mastodon")));
  expect(mismatch.status).toBe(403);
  jest.mocked(isSocialPlatformEnabled).mockReturnValue(false);
  const disabled = await POST(request());
  expect(disabled.status).toBe(400);
  expect(verifyMastodonAccount).not.toHaveBeenCalled();
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
});
it("redacts untrusted error details and never saves an unverified profile", async () => {
  jest.mocked(verifyMastodonAccount).mockRejectedValueOnce(new Error("example-token"));
  const response = await POST(request());
  expect(response.status).toBe(400);
  expect(await response.text()).not.toContain("example-token");
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
});
