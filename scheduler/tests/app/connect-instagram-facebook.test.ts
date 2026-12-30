import { NextRequest, NextResponse } from "next/server";

import { GET as start } from "@/app/api/connect/[platform]/route";
import { GET as callback } from "@/app/api/connect/callback/[platform]/route";
import { INSTAGRAM_FACEBOOK_SCOPES } from "@/lib/accounts/instagram-facebook";
import { requireInstagramAdvanced } from "@/lib/features";
import { requireAuth, requireBrowserSession } from "@/lib/middleware/auth";
import { exchangeCodeForToken, handlePlatformCallback } from "@/lib/oauth";
import { handleInstagramFacebookCallback } from "@/lib/oauth/callbacks/instagram-facebook";
import { createOAuthState, verifyOAuthState } from "@/lib/oauth/state";
import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/utils/errors";

const mockPlatform = jest.fn(async (_user: string, _feature: string) => false);
jest.mock("@/lib/feature-platforms", () => ({ hasPlatformFeature: (u: string, f: string) => mockPlatform(u, f) }));
const mockEngagement = jest.fn(async (..._args: string[]) => ["instagram"]);
jest.mock("@/lib/engagement", () => ({
  engagementPlatforms: (...args: string[]) => mockEngagement(...args),
  engagedInboxPlatforms: (...args: string[]) => mockEngagement(...args),
}));
let mockAllowNewFacebookConnections = true;

jest.mock("@/lib/accounts/instagram-facebook-config", () => ({
  allowsNewInstagramFacebookConnections: () => mockAllowNewFacebookConnections,
}));
jest.mock("@/lib/prisma", () => ({ prisma: { connectedAccount: { findFirst: jest.fn() } } }));
jest.mock("@/lib/middleware/auth", () => ({ requireAuth: jest.fn(), requireBrowserSession: jest.fn() }));
jest.mock("@/lib/features", () => ({
  getUserFeatures: async () => [],
  hasFeature: async () => false,
  requireInstagramAdvanced: jest.fn(),
}));
jest.mock("@/lib/analytics/events", () => ({ recordFunnelEvent: jest.fn(), measurementFailure: () => "test_error" }));
jest.mock("@/lib/workspaces/connections", () => ({
  workspaceConnections: async (userId: string, workspaceId: string | null) => ({
    workspaceId,
    userId: workspaceId ? "owner" : userId,
  }),
}));
jest.mock("@/lib/oauth/callbacks/instagram-facebook", () => ({ handleInstagramFacebookCallback: jest.fn() }));
jest.mock("@/lib/oauth", () => ({
  ...jest.requireActual("@/lib/oauth/state"),
  ...jest.requireActual("@/lib/oauth/errors"),
  getPlatformOAuthConfig: (platform: string) => ({
    authUrl:
      platform === "facebook"
        ? "https://www.facebook.com/v25.0/dialog/oauth"
        : "https://www.instagram.com/oauth/authorize",
    clientId: platform,
    clientSecret: "configured",
    scope: "instagram_business_basic,instagram_business_content_publish",
    responseType: "code",
  }),
  exchangeCodeForToken: jest.fn(),
  handlePlatformCallback: jest.fn(),
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockPlatform.mockResolvedValue(false);
  mockEngagement.mockResolvedValue(["instagram"]);
  jest.mocked(prisma.connectedAccount.findFirst).mockReset();
  mockAllowNewFacebookConnections = true;
  process.env.NEXT_PUBLIC_APP_URL = "https://simplepost.example";
  jest.mocked(requireAuth).mockResolvedValue({ user: { id: "fixture-user" } } as never);
  jest.mocked(exchangeCodeForToken).mockResolvedValue({ access_token: "fixture-access-token" });
});

it("requests the Page-linked scopes on the registered Facebook callback only after opt-in", async () => {
  const params = { params: Promise.resolve({ platform: "instagram" }) };
  const direct = await start(new NextRequest("https://simplepost.example/api/connect/instagram"), params);
  const optedIn = await start(
    new NextRequest("https://simplepost.example/api/connect/instagram?method=facebook"),
    params,
  );
  const url = new URL(optedIn.headers.get("location")!);
  expect(direct.headers.get("location")).toContain("https://www.instagram.com/oauth/authorize");
  expect(url.origin).toBe("https://www.facebook.com");
  expect(url.searchParams.get("scope")?.split(",")).toEqual(INSTAGRAM_FACEBOOK_SCOPES);
  expect(url.searchParams.get("redirect_uri")).toBe("https://simplepost.example/api/connect/callback/facebook");
  expect(verifyOAuthState(url.searchParams.get("state")!)).toMatchObject({
    platform: "facebook",
    instagramViaFacebook: true,
    userId: "fixture-user",
  });
});

it("dispatches the signed Facebook callback as an Instagram connection", async () => {
  const state = createOAuthState("fixture-user", "facebook", undefined, undefined, undefined, {
    instagramViaFacebook: true,
  });
  const url = new URL("https://simplepost.example/api/connect/callback/facebook");
  url.search = new URLSearchParams({ state, code: "fixture-code" }).toString();
  jest
    .mocked(handleInstagramFacebookCallback)
    .mockResolvedValue(
      NextResponse.redirect("https://simplepost.example/accounts/connect/instagram?pendingId=pending-1"),
    );

  const response = await callback(new NextRequest(url), { params: Promise.resolve({ platform: "facebook" }) });
  expect(response.headers.get("location")).toContain("/accounts/connect/instagram");
  expect(exchangeCodeForToken).toHaveBeenCalledWith(
    "facebook",
    "fixture-code",
    "https://simplepost.example/api/connect/callback/facebook",
    undefined,
  );
  expect(handleInstagramFacebookCallback).toHaveBeenCalledWith(
    expect.objectContaining({ userId: "fixture-user", accessToken: "fixture-access-token" }),
  );
  expect(handlePlatformCallback).not.toHaveBeenCalled();
});

it("lets existing Page-linked accounts reconnect while new Facebook Login connections are disabled", async () => {
  mockAllowNewFacebookConnections = false;
  const params = { params: Promise.resolve({ platform: "instagram" }) };
  const path = "https://simplepost.example/api/connect/instagram";
  const fresh = await start(new NextRequest(`${path}?method=facebook`), params);
  expect(fresh.status).toBe(400);
  jest.mocked(prisma.connectedAccount.findFirst).mockResolvedValueOnce({
    id: "stored",
    tokenMetadata: { instagramLogin: "facebook" },
  } as never);
  const reconnect = await start(new NextRequest(`${path}?reconnectAccountId=stored`), params);
  const authorization = new URL(reconnect.headers.get("location")!);
  expect(authorization.origin).toBe("https://www.facebook.com");
  expect(verifyOAuthState(authorization.searchParams.get("state")!)).toMatchObject({
    platform: "facebook",
    instagramViaFacebook: true,
    reconnectAccountId: "stored",
  });
});

it("keeps the invited admin as OAuth initiator while targeting the workspace owner", async () => {
  jest.mocked(requireBrowserSession).mockResolvedValue({ user: { id: "invited-admin" } } as never);
  const state = createOAuthState("invited-admin", "facebook", undefined, undefined, undefined, {
    instagramViaFacebook: true,
    workspaceId: "studio",
  });
  const url = new URL("https://simplepost.example/api/connect/callback/facebook");
  url.search = new URLSearchParams({ state, code: "fixture-code" }).toString();
  jest
    .mocked(handleInstagramFacebookCallback)
    .mockResolvedValue(NextResponse.redirect("https://simplepost.example/accounts"));
  await callback(new NextRequest(url), { params: Promise.resolve({ platform: "facebook" }) });
  expect(handleInstagramFacebookCallback).toHaveBeenCalledWith(
    expect.objectContaining({ workspaceId: "studio", userId: "owner", initiatorId: "invited-admin" }),
  );
});

it.each([
  ["POST_ANALYTICS", "instagram_manage_insights"],
  ["SOCIAL_INBOX", "instagram_manage_comments"],
])("limits Page login to %s", async (grant, permission) => {
  mockPlatform.mockImplementation(async (_, f) => f === grant);
  const response = await start(new NextRequest("https://simplepost.example/api/connect/instagram?method=facebook"), {
    params: Promise.resolve({ platform: "instagram" }),
  });
  expect(new URL(response.headers.get("location")!).searchParams.get("scope")?.split(",")).toEqual([
    ...INSTAGRAM_FACEBOOK_SCOPES,
    permission,
  ]);
});

it.each([false, true])("checks both workspace grants before Page inbox reconnect (owner %s)", async (enabled) => {
  mockPlatform.mockImplementation(async (u, f) => f === "SOCIAL_INBOX" && (u !== "owner" || enabled));
  jest
    .mocked(prisma.connectedAccount.findFirst)
    .mockResolvedValue({ id: "a", tokenMetadata: { instagramLogin: "facebook" } } as never);
  const res = await start(
    new NextRequest("https://simplepost.example/api/connect/instagram?workspace=team&inboxAccountId=a"),
    { params: Promise.resolve({ platform: "instagram" }) },
  );
  if (enabled) {
    expect(new URL(res.headers.get("location")!).searchParams.get("scope")?.split(",")).toContain(
      "instagram_manage_comments",
    );
    expect(prisma.connectedAccount.findFirst).toHaveBeenCalledTimes(1);
  } else {
    expect(res.status).toBe(403);
    expect(prisma.connectedAccount.findFirst).not.toHaveBeenCalled();
  }
});

it("never asks for catalog permissions on ordinary Page connections", async () => {
  const response = await start(
    new NextRequest("https://simplepost.example/api/connect/instagram?method=facebook&shopping=1"),
    { params: Promise.resolve({ platform: "instagram" }) },
  );
  expect(response.headers.get("location")).not.toMatch(/catalog_management|instagram_shopping_tag_products/);
});

it.each([
  ["both have access", [], 307],
  ["the actor lacks access", ["invited-admin"], 403],
  ["the workspace owner lacks access", ["owner"], 403],
])("checks shopping reconnects when %s", async (_label, denied, status) => {
  jest.mocked(requireBrowserSession).mockResolvedValue({ user: { id: "invited-admin" } } as never);
  jest
    .mocked(prisma.connectedAccount.findFirst)
    .mockResolvedValue({ id: "stored", tokenMetadata: { instagramLogin: "facebook" } } as never);
  jest.mocked(requireInstagramAdvanced).mockImplementation(async (id) => {
    if ((denied as string[]).includes(id)) throw new ForbiddenError("Disabled");
  });
  const result = await start(
    new NextRequest(
      "https://simplepost.example/api/connect/instagram?workspace=team&reconnectAccountId=stored&shopping=1",
    ),
    { params: Promise.resolve({ platform: "instagram" }) },
  );
  expect(result.status).toBe(status);
  if (status === 307) {
    const scopes = new URL(result.headers.get("location")!).searchParams.get("scope")?.split(",");
    expect(scopes).toContain("instagram_shopping_tag_products");
    expect(scopes).not.toContain("catalog_management");
  }
});

it("asks for nothing new and keeps Page inbox access closed without advanced engagement", async () => {
  mockPlatform.mockResolvedValue(true);
  mockEngagement.mockResolvedValue([]);
  const params = { params: Promise.resolve({ platform: "instagram" }) };
  const connect = await start(
    new NextRequest("https://simplepost.example/api/connect/instagram?method=facebook"),
    params,
  );
  expect(new URL(connect.headers.get("location")!).searchParams.get("scope")?.split(",")).toEqual(
    INSTAGRAM_FACEBOOK_SCOPES,
  );
  jest
    .mocked(prisma.connectedAccount.findFirst)
    .mockResolvedValue({ id: "a", tokenMetadata: { instagramLogin: "facebook" } } as never);
  const inbox = await start(
    new NextRequest("https://simplepost.example/api/connect/instagram?inboxAccountId=a"),
    params,
  );
  expect(inbox.status).toBe(400);
});

it("requests catalog management only for an explicit inventory check on a linked account", async () => {
  jest.mocked(requireBrowserSession).mockResolvedValue({ user: { id: "owner" } } as never);
  jest.mocked(requireInstagramAdvanced).mockImplementation(async () => {});
  jest
    .mocked(prisma.connectedAccount.findFirst)
    .mockResolvedValue({ id: "stored", tokenMetadata: { instagramLogin: "facebook" } } as never);
  const result = await start(
    new NextRequest(
      "https://simplepost.example/api/connect/instagram?method=facebook&reconnectAccountId=stored&shopping=1&inventory=1",
    ),
    { params: Promise.resolve({ platform: "instagram" }) },
  );
  expect(new URL(result.headers.get("location")!).searchParams.get("scope")?.split(",")).toEqual(
    expect.arrayContaining(["catalog_management", "instagram_shopping_tag_products"]),
  );
  expect(verifyOAuthState(new URL(result.headers.get("location")!).searchParams.get("state")!).instagramInventory).toBe(
    true,
  );
});

it("does not allow a delegated admin to authorize business inventory for the owner", async () => {
  jest.mocked(requireBrowserSession).mockResolvedValue({ user: { id: "invited-admin" } } as never);
  jest.mocked(requireInstagramAdvanced).mockImplementation(async () => {});
  jest
    .mocked(prisma.connectedAccount.findFirst)
    .mockResolvedValue({ id: "stored", tokenMetadata: { instagramLogin: "facebook" } } as never);
  const result = await start(
    new NextRequest(
      "https://simplepost.example/api/connect/instagram?method=facebook&workspace=team&reconnectAccountId=stored&shopping=1&inventory=1",
    ),
    { params: Promise.resolve({ platform: "instagram" }) },
  );
  expect(result.status).toBe(403);
});
