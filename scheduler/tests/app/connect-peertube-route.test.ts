import { NextRequest } from "next/server";

import { connectPeerTube } from "@simple-post/sdk";

import { POST } from "@/app/api/connect/peertube/route";
import { createConnectionHandoff } from "@/lib/accounts/assistant-handoff";
import { isSocialPlatformEnabled } from "@/lib/config";
import { getAccountConnectionLinks } from "@/lib/mcp/connect-guidance";
import { requireAuth } from "@/lib/middleware/auth";
import { getConnectedAccountCredentialStatus } from "@/lib/oauth/credential-health";
import { upsertConnectedAccount } from "@/lib/oauth/upsert";
import { analyticsRefreshRequestSchema } from "@/lib/post-analytics/schemas";
import { buildPostOptions } from "@/lib/posting/credentials";
import { inboxRefreshSchema } from "@/lib/social/schemas";
import { createPostSchema } from "@/lib/validations/posts";
import type { ConnectedAccount } from "@/types";

jest.mock("@/lib/middleware/auth", () => ({ requireAuth: jest.fn() }));
jest.mock("@/lib/oauth/upsert", () => ({ upsertConnectedAccount: jest.fn() }));
jest.mock("@/lib/analytics/events", () => ({ recordFunnelEvent: jest.fn(), measurementFailure: jest.fn() }));
jest.mock("@/lib/config", () => ({ ...jest.requireActual("@/lib/config"), isSocialPlatformEnabled: jest.fn() }));
jest.mock("@simple-post/sdk", () => ({ ...jest.requireActual("@simple-post/sdk"), connectPeerTube: jest.fn() }));

const instanceUrl = "https://social.example";
const destination = { instanceUrl, channelName: "studio", channelId: 9, accountId: 7 };
const profile = {
  destination,
  platformAccountId: instanceUrl + "#9",
  username: "studio@social.example",
  displayName: "Studio",
  accessToken: "access-secret",
  refreshToken: "rotated-secret",
  expiresAt: new Date(Date.now() + 3_600_000),
  refreshTokenExpiresAt: new Date(Date.now() + 1_209_600_000),
};
const request = (handoffToken?: string) =>
  new NextRequest("https://simplepost.example/api/connect/peertube", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ instanceUrl, refreshToken: "example-token", channelName: "studio", handoffToken }),
  });

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(requireAuth).mockResolvedValue({ user: { id: "user-1" } } as Awaited<ReturnType<typeof requireAuth>>);
  jest.mocked(isSocialPlatformEnabled).mockReturnValue(true);
  jest.mocked(connectPeerTube).mockResolvedValue(profile);
});

it("stores the server separately from the token after checking a manual connection", async () => {
  const response = await POST(request(createConnectionHandoff("user-1", "peertube")));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ success: true });
  expect(upsertConnectedAccount).toHaveBeenCalledWith(
    expect.objectContaining({
      userId: "user-1",
      platform: "peertube",
      platformAccountId: profile.platformAccountId,
      username: profile.username,
      accessToken: profile.accessToken,
      refreshToken: profile.refreshToken,
      expiresAt: profile.expiresAt,
      tokenMetadata: { ...destination, refreshTokenExpiresAt: profile.refreshTokenExpiresAt.toISOString() },
    }),
  );
});
it("blocks disabled connections and cross-user handoffs before provider calls", async () => {
  const mismatch = await POST(request(createConnectionHandoff("user-2", "peertube")));
  expect(mismatch.status).toBe(403);
  jest.mocked(isSocialPlatformEnabled).mockReturnValue(false);
  const disabled = await POST(request());
  expect(disabled.status).toBe(400);
  expect(connectPeerTube).not.toHaveBeenCalled();
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
});
it("redacts untrusted error details and never saves an unverified profile", async () => {
  jest.mocked(connectPeerTube).mockRejectedValueOnce(new Error("example-token"));
  const response = await POST(request());
  expect(response.status).toBe(400);
  expect(await response.text()).not.toContain("example-token");
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
});

it("handles MCP handoffs, trusted credentials, refreshability and platform filters", () => {
  expect(getAccountConnectionLinks("user-1").find((item) => item.platform === "peertube")?.connectionType).toBe(
    "manual",
  );
  const account = {
    ...profile,
    id: "a",
    platform: "peertube",
    tokenMetadata: { ...destination, refreshTokenExpiresAt: profile.refreshTokenExpiresAt.toISOString() },
  } as unknown as ConnectedAccount;
  const payload = createPostSchema.parse({
    message: "New release",
    accountIds: ["a"],
    postingMode: "now",
    accountOptions: {
      a: {
        title: "Demo",
        privacyStatus: "unlisted",
        credentials: { instanceUrl: "https://other.example", accessToken: "other" },
      },
    },
  });
  const result = buildPostOptions(account, payload.accountOptions);
  expect(result.peertube).toEqual({
    title: "Demo",
    privacyStatus: "unlisted",
    credentials: { accessToken: profile.accessToken, ...destination },
  });
  expect(getConnectedAccountCredentialStatus(account).canRefresh).toBe(true);
  const mismatch = { ...account, platformAccountId: "https://other.example#9" };
  expect(getConnectedAccountCredentialStatus(mismatch).canRefresh).toBe(false);
  expect(buildPostOptions(mismatch, payload.accountOptions).peertube?.credentials).not.toHaveProperty("instanceUrl");
  for (const schema of [analyticsRefreshRequestSchema, inboxRefreshSchema]) {
    expect(schema.parse({ platforms: ["peertube"] })).toMatchObject({ platforms: ["peertube"] });
  }
});
