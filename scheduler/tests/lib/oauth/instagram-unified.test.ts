import { handleInstagramUnifiedCallback } from "@/lib/oauth/callbacks/instagram-unified";
import { instagramUnifiedAuthorizationUrl } from "@/lib/oauth/instagram-login";
import { upsertConnectedAccount } from "@/lib/oauth/upsert";
import { prisma } from "@/lib/prisma";

jest.mock("@/lib/prisma", () => ({
  prisma: { connectedAccount: { findMany: jest.fn() }, $transaction: jest.fn() },
}));
jest.mock("@/lib/oauth/upsert", () => ({ upsertConnectedAccount: jest.fn() }));
jest.mock("@/lib/security/connected-account-secrets", () => ({
  decryptConnectedAccountSecrets: (account: object) => account,
}));

const firstId = "17841400000000001";
const secondId = "17841400000000002";
const legacyId = "17840000000000003";
const permissions = ["instagram_basic", "instagram_content_publish", "instagram_manage_comments"];
const config = { clientId: "12", clientSecret: "app-secret", configId: "34" };
const context = {
  userId: "owner",
  workspaceId: "workspace",
  platform: "instagram",
  baseURL: "https://app.simplepost.social",
  tokenData: { access_token: "unified-token" },
  accessToken: "unified-token",
  refreshToken: null,
  scope: undefined,
  expiresIn: undefined,
  tokenMetadata: null,
};
const existingAccount = {
  id: "existing-account",
  platformAccountId: legacyId,
  updatedAt: new Date("2026-11-01T00:00:00Z"),
  username: "creator",
  accessToken: "legacy-token",
  scope: "instagram_business_basic,instagram_business_content_publish,instagram_business_manage_comments",
};
const json = (value: unknown) => new Response(JSON.stringify(value));

let fetchGraph: jest.SpiedFunction<typeof fetch>;
function mockGrant({
  scopes = permissions,
  identityAlias = legacyId,
  expiresAt = 0,
}: { scopes?: string[]; identityAlias?: string | null; expiresAt?: number } = {}) {
  fetchGraph.mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === "graph.instagram.com") {
      expect(init?.headers).toEqual({ Authorization: "Bearer legacy-token" });
      return json({ id: "123", user_id: legacyId, username: "creator" });
    }
    expect(url.origin).toBe("https://graph.facebook.com");
    expect(url.pathname.startsWith("/v27.0/")).toBe(true);
    switch (url.pathname.replace("/v27.0/", "")) {
      case "debug_token": {
        expect(url.searchParams.get("input_token")).toBe("unified-token");
        expect(init?.headers).toEqual({ Authorization: "Bearer 12|app-secret" });
        return json({ data: { app_id: "12", is_valid: true, scopes, expires_at: expiresAt } });
      }
      case "me": {
        return json({ client_business_id: "56" });
      }
      case "me/assigned_instagram_accounts": {
        return url.searchParams.has("after")
          ? json({ data: [{ id: secondId, username: "another" }] })
          : json({
              data: [{ id: firstId, username: "creator" }],
              paging: { next: "https://example.com/untrusted", cursors: { after: "second" } },
            });
      }
      case firstId: {
        return new Response(
          `{"id":${firstId},"username":"creator","legacy_instagram_user_id":${JSON.stringify(identityAlias)}}`,
        );
      }
      case secondId: {
        return json({ id: secondId, username: "another" });
      }
      default: {
        throw new Error(`Unexpected Meta path: ${url.pathname}`);
      }
    }
  });
}

const env = process.env;
const tx = {} as never;
beforeEach(() => {
  jest.clearAllMocks();
  jest.replaceProperty(process, "env", {
    ...env,
    INSTAGRAM_UNIFIED_CLIENT_ID: config.clientId,
    INSTAGRAM_UNIFIED_CLIENT_SECRET: config.clientSecret,
    INSTAGRAM_UNIFIED_CONFIG_ID: config.configId,
  });
  fetchGraph = jest.spyOn(globalThis, "fetch");
  jest.mocked(prisma.connectedAccount.findMany).mockResolvedValue([]);
  jest.mocked(prisma.$transaction).mockImplementation((callback) => callback(tx));
});
afterEach(() => jest.restoreAllMocks());

it("opens Unified Login with both providers and the app configuration", () => {
  const callback = context.baseURL + "/api/connect/callback/instagram";
  const url = instagramUnifiedAuthorizationUrl(config, callback, "signed-state");
  expect(url.origin).toBe("https://www.facebook.com");
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    client_id: "12",
    config_id: "34",
    redirect_uri: callback,
    state: "signed-state",
    response_type: "code",
    prompt: "login",
  });
  expect(url.searchParams.has("scope")).toBe(false);
});

it("stores the professional accounts Meta assigns, preserving large IDs and the non-expiring grant", async () => {
  mockGrant();
  const response = await handleInstagramUnifiedCallback(context, false);
  expect(response.headers.get("location")).toContain("success=true&platform=instagram");
  expect(upsertConnectedAccount).toHaveBeenCalledTimes(2);
  expect(upsertConnectedAccount).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({
      platformAccountId: firstId,
      workspaceId: "workspace",
      accessToken: "unified-token",
      expiresAt: null,
      refreshToken: null,
      tokenMetadata: { instagramLogin: "unified", instagramBusinessId: "56", instagramConfigId: "34" },
    }),
    tx,
  );
  expect(upsertConnectedAccount).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({ platformAccountId: secondId }),
    tx,
  );
});

it("upgrades only the selected account in place when Meta returns its former ID", async () => {
  const expiresAt = Math.floor(Date.now() / 1000) + 86_400;
  mockGrant({ expiresAt });
  jest.mocked(prisma.connectedAccount.findMany).mockResolvedValue([existingAccount] as never);
  await handleInstagramUnifiedCallback({ ...context, reconnectAccountId: existingAccount.id }, false);
  expect(prisma.connectedAccount.findMany).toHaveBeenCalledWith({
    where: { userId: "owner", workspaceId: "workspace", platform: "instagram" },
  });
  expect(upsertConnectedAccount).toHaveBeenCalledTimes(1);
  expect(upsertConnectedAccount).toHaveBeenCalledWith(
    expect.objectContaining({
      platformAccountId: firstId,
      reconnectAccountId: existingAccount.id,
      previousIdentity: { platformAccountId: legacyId, updatedAt: existingAccount.updatedAt },
      expiresAt: new Date(expiresAt * 1000),
    }),
    tx,
  );
});

it("preserves the current credentials when the same handle has a different Meta identity", async () => {
  mockGrant({ identityAlias: null });
  jest.mocked(prisma.connectedAccount.findMany).mockResolvedValue([existingAccount] as never);
  await expect(
    handleInstagramUnifiedCallback({ ...context, reconnectAccountId: existingAccount.id }, false),
  ).rejects.toMatchObject({ code: "reconnect_account_mismatch" });
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
});

it("preserves the current credentials when the new grant would drop comment access", async () => {
  mockGrant({ scopes: ["instagram_basic", "instagram_content_publish"] });
  jest.mocked(prisma.connectedAccount.findMany).mockResolvedValue([existingAccount] as never);
  await expect(
    handleInstagramUnifiedCallback({ ...context, reconnectAccountId: existingAccount.id }, false),
  ).rejects.toThrow("The new grant omits an existing Instagram permission.");
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
});
