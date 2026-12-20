import { NextRequest, NextResponse } from "next/server";

import { GET as start } from "@/app/api/connect/[platform]/route";
import { GET as callback } from "@/app/api/connect/callback/[platform]/route";
import { INSTAGRAM_FACEBOOK_SCOPES } from "@/lib/accounts/instagram-facebook";
import { requireInstagramDiscovery } from "@/lib/features";
import { requireAuth, requireBrowserSession } from "@/lib/middleware/auth";
import { exchangeCodeForToken, handlePlatformCallback } from "@/lib/oauth";
import { handleInstagramFacebookCallback } from "@/lib/oauth/callbacks/instagram-facebook";
import { createOAuthState, verifyOAuthState } from "@/lib/oauth/state";
import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/utils/errors";

let mockAllowNewFacebookConnections = true;

jest.mock("@/lib/accounts/instagram-facebook-config", () => ({
  allowsNewInstagramFacebookConnections: () => mockAllowNewFacebookConnections,
}));
jest.mock("@/lib/prisma", () => ({ prisma: { connectedAccount: { findFirst: jest.fn() } } }));
jest.mock("@/lib/middleware/auth", () => ({ requireAuth: jest.fn(), requireBrowserSession: jest.fn() }));
jest.mock("@/lib/features", () => ({
  hasFeature: async () => false,
  requireBigBang: jest.fn(),
  requireInstagramDiscovery: jest.fn(),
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

it("never asks for catalog permissions on ordinary Page connections", async () => {
  const response = await start(
    new NextRequest("https://simplepost.example/api/connect/instagram?method=facebook&shopping=1"),
    { params: Promise.resolve({ platform: "instagram" }) },
  );
  expect(response.headers.get("location")).not.toMatch(/catalog_management|instagram_shopping_tag_products/);
});

it.each([false, true])("checks discovery on an explicit shopping reconnect (enabled %s)", async (enabled) => {
  jest
    .mocked(prisma.connectedAccount.findFirst)
    .mockResolvedValueOnce({ id: "stored", tokenMetadata: { instagramLogin: "facebook" } } as never);
  if (!enabled) jest.mocked(requireInstagramDiscovery).mockRejectedValueOnce(new ForbiddenError("Disabled"));
  const result = await start(
    new NextRequest("https://simplepost.example/api/connect/instagram?reconnectAccountId=stored&shopping=1"),
    { params: Promise.resolve({ platform: "instagram" }) },
  );
  expect(requireInstagramDiscovery).toHaveBeenCalledWith("fixture-user");
  if (enabled) {
    const scopes = new URL(result.headers.get("location")!).searchParams.get("scope")?.split(",");
    expect(scopes).toEqual(expect.arrayContaining(["catalog_management", "instagram_shopping_tag_products"]));
  } else {
    expect(result.headers.get("location")).toBeNull();
    expect(result.status).toBe(403);
  }
});
