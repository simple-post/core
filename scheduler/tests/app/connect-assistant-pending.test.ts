import { NextRequest } from "next/server";

import { GET, POST } from "@/app/api/connect/pending/[id]/route";
import { recordFunnelEvent } from "@/lib/analytics/events";
import { upsertConnectedAccount } from "@/lib/oauth";
import { handleFacebookCallback } from "@/lib/oauth/callbacks/facebook";
import { prisma } from "@/lib/prisma";
import { encryptConnectedAccountSecrets } from "@/lib/security/connected-account-secrets";

jest.mock("@/lib/middleware/auth", () => ({ requireAuth: async () => ({ user: { id: "user-1" } }) }));
jest.mock("@/lib/analytics/events", () => ({ recordFunnelEvent: jest.fn(), measurementFailure: () => "test_failure" }));
jest.mock("@/lib/oauth", () => ({ upsertConnectedAccount: jest.fn() }));
jest.mock("@/lib/prisma", () => ({
  prisma: {
    pendingOAuthConnection: { deleteMany: jest.fn(), create: jest.fn(), findFirst: jest.fn(), delete: jest.fn() },
    $transaction: jest.fn(),
  },
}));

it("retains AI origin through Facebook page selection and counts completion only after saving", async () => {
  const pending = {
    id: "pending-1",
    platform: "facebook",
    userId: "user-1",
    expiresAt: new Date(Date.now() + 60_000),
    data: {},
  };
  (prisma.pendingOAuthConnection.create as jest.Mock).mockImplementation(async (input: { data: { data: object } }) => {
    pending.data = input.data.data as object;
    return pending as never;
  });
  jest.mocked(prisma.pendingOAuthConnection.findFirst).mockResolvedValue(pending as never);
  jest
    .mocked(prisma.$transaction)
    .mockImplementation(async (callback: unknown) => (callback as (tx: typeof prisma) => Promise<unknown>)(prisma));
  const fetchMock = jest
    .spyOn(global, "fetch")
    .mockResolvedValue(
      new Response(JSON.stringify({ data: [{ id: "page-1", name: "Test Page", access_token: "provider-secret" }] })),
    );
  try {
    await handleFacebookCallback({
      userId: "user-1",
      platform: "facebook",
      baseURL: "https://simplepost.example",
      tokenData: {},
      accessToken: "private-token",
      refreshToken: null,
      expiresIn: undefined,
      scope: "pages_manage_posts",
      tokenMetadata: null,
      source: "assistant_handoff",
    });
    expect(pending.data).toMatchObject({ source: "assistant_handoff" });
    expect(recordFunnelEvent).not.toHaveBeenCalled();
    const params = { params: Promise.resolve({ id: pending.id }) };
    const picker = await GET(new NextRequest(`https://simplepost.example/api/connect/pending/${pending.id}`), params);
    const pickerText = JSON.stringify(await picker.json());
    expect(pickerText).not.toContain("provider-secret");
    expect(pickerText).not.toContain("source");
    const saved = await POST(
      new NextRequest(`https://simplepost.example/api/connect/pending/${pending.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ selectedAccountIds: ["page-1"] }),
      }),
      params,
    );
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ success: true, source: "assistant_handoff" });
    expect(upsertConnectedAccount).toHaveBeenCalledWith(
      expect.objectContaining({ platformAccountId: "page-1", userId: "user-1" }),
      prisma,
    );
    expect(recordFunnelEvent).toHaveBeenCalledWith("user-1", "social_connection_completed", {
      key: "pending:pending-1",
      properties: { platform: "facebook", source: "assistant_handoff" },
    });
  } finally {
    fetchMock.mockRestore();
  }
});

it("saves only the chosen Instagram account, with its decrypted token and login metadata", async () => {
  jest.clearAllMocks();
  const expires = new Date(Date.now() + 86_400_000);
  const storedCredentials = encryptConnectedAccountSecrets({ accessToken: "system-user-token" });
  const pending = {
    id: "pending-ig",
    platform: "instagram",
    userId: "user-1",
    expiresAt: new Date(Date.now() + 60_000),
    data: {
      instagramGrant: {
        accessToken: storedCredentials.accessToken,
        expiresAt: expires.toISOString(),
        tokenMetadata: { instagramLogin: "unified", instagramConfigId: "123", instagramBusinessId: "456" },
      },
      scope: "instagram_basic,instagram_content_publish",
      accounts: [
        { id: "100", username: "first", legacyAccountIds: ["100", "10"] },
        {
          id: "200",
          username: "second",
          reconnectAccountId: "existing-row",
          legacyAccountIds: ["200", "20"],
          previousIdentity: { platformAccountId: "20", updatedAt: "2026-01-01T00:00:00.000Z" },
        },
      ],
    },
  };
  jest.mocked(prisma.pendingOAuthConnection.findFirst).mockResolvedValue(pending as never);
  jest.mocked(prisma.$transaction).mockImplementation((callback) => callback(prisma));
  const params = { params: Promise.resolve({ id: pending.id }) };
  const url = "http://localhost/api/connect/pending/" + pending.id;
  const select = (selectedAccountIds: string[]) =>
    POST(new NextRequest(url, { method: "POST", body: JSON.stringify({ selectedAccountIds }) }), params);

  const picker = await GET(new NextRequest(url), params);
  const response = JSON.stringify(await picker.json());
  expect(response).not.toContain(storedCredentials.accessToken);
  expect(response).not.toContain("legacyAccountIds");
  expect(response).not.toContain("instagramGrant");
  const multiple = await select(["100", "200"]);
  expect(multiple.status).toBe(400);
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
  expect(prisma.pendingOAuthConnection.delete).not.toHaveBeenCalled();

  const saved = await select(["200"]);
  expect(saved.status).toBe(200);
  expect(await saved.json()).toMatchObject({ success: true, count: 1 });
  expect(upsertConnectedAccount).toHaveBeenCalledTimes(1);
  expect(upsertConnectedAccount).toHaveBeenCalledWith(
    expect.objectContaining({
      platformAccountId: "200",
      accessToken: "system-user-token",
      expiresAt: expires,
      tokenMetadata: expect.objectContaining({ instagramLogin: "unified", instagramLegacyAccountIds: ["200", "20"] }),
      reconnectAccountId: "existing-row",
      previousIdentity: { platformAccountId: "20", updatedAt: new Date("2026-01-01") },
    }),
    prisma,
  );
});
