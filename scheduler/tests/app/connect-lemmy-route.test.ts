import { NextRequest } from "next/server";

import { loginLemmy, verifyLemmyConnection } from "@simple-post/sdk";

import { POST } from "@/app/api/connect/lemmy/route";
import { createConnectionHandoff } from "@/lib/accounts/assistant-handoff";
import { isSocialPlatformEnabled } from "@/lib/config";
import { requireAuth } from "@/lib/middleware/auth";
import { upsertConnectedAccount } from "@/lib/oauth/upsert";

jest.mock("@/lib/middleware/auth", () => ({ requireAuth: jest.fn() }));
jest.mock("@/lib/oauth/upsert", () => ({ upsertConnectedAccount: jest.fn() }));
jest.mock("@/lib/analytics/events", () => ({ recordFunnelEvent: jest.fn(), measurementFailure: jest.fn() }));
jest.mock("@/lib/config", () => ({ ...jest.requireActual("@/lib/config"), isSocialPlatformEnabled: jest.fn() }));
jest.mock("@simple-post/sdk", () => ({
  ...jest.requireActual("@simple-post/sdk"),
  loginLemmy: jest.fn(),
  verifyLemmyConnection: jest.fn(),
}));

const instanceUrl = "https://social.example";
const metadata = {
  instanceUrl,
  community: "news@social.example",
  personId: 5,
  communityId: 19,
  apiVersion: "v3" as const,
};
const profile = {
  metadata,
  id: instanceUrl + "#5/19",
  username: "ada@social.example",
  displayName: "!news@social.example · ada@social.example",
  postCount: 4,
  commentCount: 23,
  restricted: false,
  sensitive: false,
};
const request = (handoffToken?: string, login?: object) =>
  new NextRequest("https://simplepost.example/api/connect/lemmy", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      instanceUrl,
      community: "news",
      ...(login ?? { accessToken: "example-token" }),
      handoffToken,
    }),
  });

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(requireAuth).mockResolvedValue({ user: { id: "user-1" } } as Awaited<ReturnType<typeof requireAuth>>);
  jest.mocked(isSocialPlatformEnabled).mockReturnValue(true);
  jest.mocked(verifyLemmyConnection).mockResolvedValue(profile);
});

it("stores the server separately from the token after checking a manual connection", async () => {
  const response = await POST(request(createConnectionHandoff("user-1", "lemmy")));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ success: true });
  expect(upsertConnectedAccount).toHaveBeenCalledWith(
    expect.objectContaining({
      userId: "user-1",
      platform: "lemmy",
      platformAccountId: profile.id,
      username: profile.username,
      accessToken: "example-token",
      tokenMetadata: metadata,
    }),
  );
});
it("blocks disabled connections and cross-user handoffs before provider calls", async () => {
  const mismatch = await POST(request(createConnectionHandoff("user-2", "lemmy")));
  expect(mismatch.status).toBe(403);
  jest.mocked(isSocialPlatformEnabled).mockReturnValue(false);
  const disabled = await POST(request());
  expect(disabled.status).toBe(400);
  expect(verifyLemmyConnection).not.toHaveBeenCalled();
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
});
it("redacts untrusted error details and never saves an unverified profile", async () => {
  jest.mocked(verifyLemmyConnection).mockRejectedValueOnce(new Error("example-token"));
  const response = await POST(request());
  expect(response.status).toBe(400);
  expect(await response.text()).not.toContain("example-token");
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
});

it("exchanges a password and 2FA code for a session, only persisting the session", async () => {
  jest.mocked(loginLemmy).mockResolvedValueOnce("example-token");
  const login = { username: "ada", password: "private-password", totp: "012345" };
  const response = await POST(request(undefined, login));
  expect(response.status).toBe(200);
  expect(loginLemmy).toHaveBeenCalledWith(expect.objectContaining(login));
  expect(verifyLemmyConnection).toHaveBeenCalledWith({ instanceUrl, community: "news", accessToken: "example-token" });
  expect(JSON.stringify(jest.mocked(upsertConnectedAccount).mock.calls)).not.toMatch(/private-password|012345/u);
});
it("fails closed for competing credentials and restricted communities", async () => {
  const mixed = await POST(request(undefined, { username: "ada", password: "secret", accessToken: "private-token" }));
  expect(mixed.status).toBe(400);
  expect(verifyLemmyConnection).not.toHaveBeenCalled();
  jest.mocked(verifyLemmyConnection).mockResolvedValueOnce({ ...profile, restricted: true });
  const restricted = await POST(request());
  expect(restricted.status).toBe(400);
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
});
