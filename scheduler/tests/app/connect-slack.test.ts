import { NextRequest } from "next/server";

import { listSlackChannels } from "@simple-post/sdk";

import { GET, POST } from "@/app/api/connect/pending/[id]/route";
import { recordFunnelEvent } from "@/lib/analytics/events";
import { upsertConnectedAccount } from "@/lib/oauth";
import { handleSlackCallback } from "@/lib/oauth/callbacks/slack";
import { prisma } from "@/lib/prisma";

jest.mock("@/lib/middleware/auth", () => ({ requireAuth: async () => ({ user: { id: "user-1" } }) }));
jest.mock("@/lib/analytics/events", () => ({ recordFunnelEvent: jest.fn(), measurementFailure: () => "test_failure" }));
jest.mock("@/lib/oauth", () => ({ upsertConnectedAccount: jest.fn() }));
jest.mock("@/lib/prisma", () => ({
  prisma: {
    pendingOAuthConnection: { deleteMany: jest.fn(), create: jest.fn(), findFirst: jest.fn(), delete: jest.fn() },
    $transaction: jest.fn(),
  },
}));

jest.mock("@simple-post/sdk", () => ({ ...jest.requireActual("@simple-post/sdk"), listSlackChannels: jest.fn() }));
jest.mock("@/lib/security/connected-account-secrets", () => ({
  ...jest.requireActual("@/lib/security/connected-account-secrets"),
  encryptConnectedAccountSecrets: () => ({ accessToken: "encrypted" }),
  decryptConnectedAccountSecrets: () => ({ accessToken: "xoxb-fake" }),
}));

it("keeps the bot token encrypted while choosing channels and rechecks every selection before committing", async () => {
  const pending = {
    id: "pending-1",
    platform: "slack",
    userId: "user-1",
    expiresAt: new Date(Date.now() + 60_000),
    data: {},
  };
  (prisma.pendingOAuthConnection.create as jest.Mock).mockImplementation(async (input: { data: { data: object } }) => {
    pending.data = input.data.data;
    return pending;
  });
  jest.mocked(prisma.pendingOAuthConnection.findFirst).mockResolvedValue(pending as never);
  jest
    .mocked(prisma.$transaction)
    .mockImplementation(async (callback: unknown) => (callback as (tx: typeof prisma) => Promise<unknown>)(prisma));
  const teamId = "T123ABC",
    installerId = "U123ABC",
    botUserId = "U333ABC";
  const tokenData = { teamId, installerId, botUserId };
  const channels = ["C123ABC", "G123ABC"].map((channelId, index) => ({
    id: teamId + ":" + channelId + (index ? ":private" : ":public"),
    displayName: "Channel " + index,
    username: "channel" + index,
    metadata: { ...tokenData, channelId, isPrivate: index > 0 },
  }));
  const redirect = await handleSlackCallback({
    userId: "user-1",
    platform: "slack",
    baseURL: "https://simplepost.example",
    tokenData,
    accessToken: "xoxb-fake",
    refreshToken: null,
    expiresIn: undefined,
    scope: "chat:write",
    tokenMetadata: null,
    source: "assistant_handoff",
  });
  expect(redirect.headers.get("location")).toBe(
    "https://simplepost.example/accounts/connect/slack?pendingId=pending-1",
  );
  expect(pending.data).toMatchObject({ slack: { accessToken: "encrypted", ...tokenData }, accounts: [] });
  expect(JSON.stringify(pending.data)).not.toContain("xoxb-fake");
  const params = { params: Promise.resolve({ id: pending.id }) };
  const endpoint = "https://simplepost.example/api/connect/pending/pending-1";
  const save = () =>
    POST(
      new NextRequest(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ selectedAccountIds: channels.map((c) => c.id) }),
      }),
      params,
    );
  jest
    .mocked(listSlackChannels)
    .mockResolvedValueOnce(channels)
    .mockResolvedValueOnce([channels[0]])
    .mockResolvedValueOnce(channels);
  const picker = await GET(new NextRequest(endpoint), params);
  expect(await picker.json()).toEqual({
    id: pending.id,
    platform: "slack",
    accounts: channels.map((c) => ({ id: c.id, name: c.displayName })),
  });
  expect(listSlackChannels).toHaveBeenCalledWith({ ...tokenData, botToken: "xoxb-fake" });
  const expired = await save();
  expect(expired.status).toBe(410);
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
  const saved = await save();
  expect(saved.status).toBe(200);
  expect(await saved.json()).toMatchObject({ success: true, source: "assistant_handoff" });
  for (const c of channels)
    expect(upsertConnectedAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        platformAccountId: c.id,
        platform: "slack",
        userId: "user-1",
        accessToken: "xoxb-fake",
        tokenMetadata: c.metadata,
      }),
      prisma,
    );
  expect(recordFunnelEvent).toHaveBeenCalledWith("user-1", "social_connection_completed", expect.anything());
});
