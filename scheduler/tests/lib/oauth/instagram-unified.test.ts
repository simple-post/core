import { handleInstagramUnifiedCallback } from "@/lib/oauth/callbacks/instagram-unified";
import { instagramUnifiedAuthorizationUrl } from "@/lib/oauth/instagram-login";
import { verifyOAuthState } from "@/lib/oauth/state";
import { upsertConnectedAccount } from "@/lib/oauth/upsert";
import { prisma } from "@/lib/prisma";

jest.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: { findMany: jest.fn() },
    pendingOAuthConnection: { create: jest.fn(), deleteMany: jest.fn() },
    $transaction: jest.fn(),
  },
}));
jest.mock("@/lib/oauth/upsert", () => ({ upsertConnectedAccount: jest.fn() }));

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
  tokenMetadata: null,
  scope: "instagram_business_basic,instagram_business_content_publish,instagram_business_manage_comments",
};
const json = (value: unknown) => new Response(JSON.stringify(value));

let fetchGraph: jest.SpiedFunction<typeof fetch>;
function mockGrant({
  scopes = permissions,
  identityAlias = legacyId,
  username = "creator",
  legacyRevoked = false,
  multiple = true,
  expiresAt = 0,
}: {
  scopes?: string[];
  identityAlias?: string | null;
  username?: string;
  legacyRevoked?: boolean;
  multiple?: boolean;
  expiresAt?: number;
} = {}) {
  fetchGraph.mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === "graph.instagram.com") {
      expect(init?.headers).toEqual({ Authorization: "Bearer legacy-token" });
      return legacyRevoked
        ? Response.json({ error: { code: 190 } }, { status: 400 })
        : json({ id: "123", user_id: legacyId, username: "creator" });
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
              data: [{ id: firstId, username }],
              ...(multiple && { paging: { next: "https://example.com/untrusted", cursors: { after: "second" } } }),
            });
      }
      case firstId: {
        return new Response(
          `{"id":${firstId},"username":${JSON.stringify(username)},"legacy_instagram_user_id":${JSON.stringify(identityAlias)}}`,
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
  jest.mocked(prisma.pendingOAuthConnection.create).mockResolvedValue({ id: "pending" } as never);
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

it("stages multiple grants without consuming plan slots or exposing the token", async () => {
  mockGrant();
  const response = await handleInstagramUnifiedCallback(context, false);
  expect(response.headers.get("location")).toContain("/accounts/connect/instagram?pendingId=pending");
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
  const { data } = jest.mocked(prisma.pendingOAuthConnection.create).mock.calls[0][0];
  expect(data.data).toMatchObject({
    workspaceId: "workspace",
    accounts: [{ id: firstId, legacyAccountIds: [firstId, legacyId] }, { id: secondId }],
    instagramGrant: {
      expiresAt: null,
      tokenMetadata: { instagramLogin: "unified", instagramBusinessId: "56", instagramConfigId: "34" },
    },
  });
  expect(JSON.stringify(data.data)).not.toContain("unified-token");
});

it("saves a single fresh account with its full Meta ID and non-expiring grant", async () => {
  mockGrant({ multiple: false });
  const response = await handleInstagramUnifiedCallback(context, false);
  expect(response.headers.get("location")).toContain("success=true&platform=instagram");
  expect(upsertConnectedAccount).toHaveBeenCalledWith(
    expect.objectContaining({
      platformAccountId: firstId,
      workspaceId: "workspace",
      accessToken: "unified-token",
      expiresAt: null,
      tokenMetadata: expect.objectContaining({ instagramLogin: "unified" }),
    }),
    tx,
  );
});

it("keeps an eligible profile selectable when another profile cannot be verified", async () => {
  mockGrant({ identityAlias: null, legacyRevoked: true });
  jest.mocked(prisma.connectedAccount.findMany).mockResolvedValue([existingAccount] as never);
  const response = await handleInstagramUnifiedCallback(context, false);
  expect(response.headers.get("location")).toContain("/accounts/connect/instagram?pendingId=pending");
  const { data } = jest.mocked(prisma.pendingOAuthConnection.create).mock.calls[0][0];
  expect(data.data).toMatchObject({ accounts: [{ id: secondId }] });
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
});

it("signs a legacy recovery for only the targeted account when its old token cannot prove identity", async () => {
  mockGrant({ identityAlias: null, legacyRevoked: true });
  jest.mocked(prisma.connectedAccount.findMany).mockResolvedValue([existingAccount] as never);
  const response = await handleInstagramUnifiedCallback({ ...context, reconnectAccountId: existingAccount.id }, true);
  const url = new URL(response.headers.get("location")!);
  expect(url.pathname).toBe("/api/connect/instagram");
  expect(verifyOAuthState(url.searchParams.get("legacyRecovery")!)).toMatchObject({
    userId: "owner",
    platform: "instagram",
    workspaceId: "workspace",
    reconnectAccountId: existingAccount.id,
    inboxAccountId: existingAccount.id,
    instagramLegacyRecovery: true,
  });
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
});

it("returns the missing inbox permission before replacing credentials", async () => {
  mockGrant({ scopes: ["instagram_basic", "instagram_content_publish"] });
  const response = await handleInstagramUnifiedCallback({ ...context, reconnectAccountId: existingAccount.id }, true);
  expect(response.headers.get("location")).toContain("/inbox?connection=permissions");
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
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

it("reconnects a renamed profile when both grants confirm a shared Meta ID", async () => {
  mockGrant({ identityAlias: "123", username: "renamed" });
  jest.mocked(prisma.connectedAccount.findMany).mockResolvedValue([existingAccount] as never);
  await handleInstagramUnifiedCallback({ ...context, reconnectAccountId: existingAccount.id }, false);
  expect(upsertConnectedAccount).toHaveBeenCalledTimes(1);
  expect(upsertConnectedAccount).toHaveBeenCalledWith(
    expect.objectContaining({ reconnectAccountId: existingAccount.id, username: "renamed" }),
    tx,
  );
  expect(
    fetchGraph.mock.calls.filter(([input]) => new URL(String(input)).hostname === "graph.instagram.com"),
  ).toHaveLength(1);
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
