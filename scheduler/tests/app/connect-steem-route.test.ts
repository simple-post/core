import { NextRequest } from "next/server";

import { verifySteemAccount } from "@simple-post/sdk";

import { POST } from "@/app/api/connect/steem/route";
import { createConnectionHandoff } from "@/lib/accounts/assistant-handoff";
import { isSocialPlatformEnabled } from "@/lib/config";
import { isSensitiveKey } from "@/lib/logger/sensitive-keys";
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
jest.mock("@simple-post/sdk", () => ({ ...jest.requireActual("@simple-post/sdk"), verifySteemAccount: jest.fn() }));

const postingKey = "5K" + "a".repeat(49);
const profile = { username: "alice", platformAccountId: "alice" };
const request = (changes: Record<string, string> = {}) =>
  new NextRequest("https://simplepost.example/api/connect/steem", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "alice", postingKey, ...changes }),
  });
beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(requireAuth).mockResolvedValue({ user: { id: "user-1" } } as Awaited<ReturnType<typeof requireAuth>>);
  jest.mocked(isSocialPlatformEnabled).mockReturnValue(true);
  jest.mocked(verifySteemAccount).mockResolvedValue(profile);
});

it("connects only a verified Steem posting authority and returns no secrets", async () => {
  const response = await POST(request({ handoffToken: createConnectionHandoff("user-1", "steem") }));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ success: true });
  expect(verifySteemAccount).toHaveBeenCalledWith({ username: "alice", postingKey });
  expect(upsertConnectedAccount).toHaveBeenCalledWith(
    expect.objectContaining({
      ...profile,
      platform: "steem",
      accessToken: postingKey,
      userId: "user-1",
      refreshToken: null,
      expiresAt: null,
    }),
  );
  expect(isSensitiveKey("postingKey")).toBe(true);
});

it("rejects master passwords, endpoint overrides, disabled providers and cross-user handoffs", async () => {
  expect(await POST(request({ postingKey: "P" + postingKey }))).toMatchObject({ status: 400 });
  expect(await POST(request({ instanceUrl: "https://other.example" }))).toMatchObject({ status: 400 });
  expect(await POST(request({ handoffToken: createConnectionHandoff("user-2", "steem") }))).toMatchObject({
    status: 403,
  });
  jest.mocked(isSocialPlatformEnabled).mockReturnValue(false);
  expect(await POST(request())).toMatchObject({ status: 400 });
  expect(verifySteemAccount).not.toHaveBeenCalled();
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
});

it("does not reflect RPC responses or store a rejected key", async () => {
  jest.mocked(verifySteemAccount).mockRejectedValueOnce(new Error(postingKey));
  const result = await POST(request());
  expect(result.status).toBe(400);
  expect(await result.text()).not.toContain(postingKey);
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
});

it("accepts the Steem destination in MCP, analytics and Inbox and always uses trusted credentials", () => {
  expect(getAccountConnectionLinks("user-1").find((item) => item.platform === "steem")?.connectionType).toBe("manual");
  const account = {
    ...profile,
    id: "a",
    platform: "steem",
    accessToken: postingKey,
    expiresAt: null,
  } as unknown as ConnectedAccount;
  const payload = createPostSchema.parse({
    message: "New demo",
    accountIds: ["a"],
    postingMode: "now",
    accountOptions: {
      a: { title: "Demo", tags: ["video", "news"], credentials: { username: "bob", postingKey: "ignored" } },
    },
  });
  const options = buildPostOptions(account, payload.accountOptions);
  expect(options.steem).toEqual({
    title: "Demo",
    tags: ["video", "news"],
    credentials: { username: "alice", postingKey },
  });
  expect(getConnectedAccountCredentialStatus(account).canRefresh).toBe(false);
  for (const schema of [analyticsRefreshRequestSchema, inboxRefreshSchema])
    expect(schema.parse({ platforms: ["steem"] })).toMatchObject({ platforms: ["steem"] });
});
