import { NextRequest } from "next/server";

import { GET } from "@/app/api/connect/[platform]/route";
import { getUserFeatures, hasFeature } from "@/lib/features";
import { createOAuthState } from "@/lib/oauth";
import { pushBlueskyAuthorization } from "@/lib/oauth/bluesky-authorization";
import { getPlatformOAuthConfig } from "@/lib/oauth/config";
import { prisma } from "@/lib/prisma";

jest.mock("@/lib/middleware/auth", () => ({ requireAuth: async () => ({ user: { id: "user-1" } }) }));
const mockEngaged = jest.fn(async (): Promise<string[]> => []);
jest.mock("@/lib/engagement", () => ({
  engagementPlatforms: () => mockEngaged(),
  engagedInboxPlatforms: () => mockEngaged(),
}));
jest.mock("@/lib/features", () => ({
  getUserFeatures: jest.fn(async () => []),
  hasFeature: jest.fn(),
}));
jest.mock("@/lib/prisma", () => ({
  prisma: { connectedAccount: { findFirst: jest.fn() }, userFeature: { findUnique: jest.fn() } },
}));
jest.mock("@/lib/analytics/events", () => ({ recordFunnelEvent: jest.fn(), measurementFailure: () => "test_error" }));
jest.mock("@/lib/config", () => ({ isSocialPlatformEnabled: () => true }));
jest.mock("@/lib/oauth/bluesky-authorization", () => ({
  pushBlueskyAuthorization: jest.fn(async (url: URL) => {
    const destination = new URL(url);
    destination.search = "?client_id=client&request_uri=urn:example:request";
    return { destination, session: "oauth-session" };
  }),
}));
jest.mock("@/lib/oauth", () => {
  const config = jest.requireActual<{ getPlatformOAuthConfig: typeof getPlatformOAuthConfig }>("@/lib/oauth/config");
  return {
    getPlatformOAuthConfig: (platform: string) => ({ ...config.getPlatformOAuthConfig(platform), clientId: "client" }),
    createOAuthState: jest.fn(() => "signed-state"),
    generatePkce: () => ({ codeVerifier: "verifier", codeChallenge: "challenge" }),
    setPkceCookie: jest.fn(),
  };
});

it("requests account selection and consent while retaining offline access and state", async () => {
  const response = await GET(new NextRequest("https://app.simplepost.social/api/connect/youtube"), {
    params: Promise.resolve({ platform: "youtube" }),
  });

  expect(response.status).toBe(307);
  const url = new URL(response.headers.get("location")!);
  expect(url.origin).toBe("https://accounts.google.com");
  expect(url.searchParams.get("prompt")?.split(" ").sort()).toEqual(["consent", "select_account"]);
  expect(url.searchParams.get("access_type")).toBe("offline");
  expect(url.searchParams.get("state")).toBe("signed-state");
  expect(url.searchParams.get("redirect_uri")).toMatch(/\/api\/connect\/callback\/youtube$/);
});

it.each([false, true])("retains YouTube base scopes for an analytics grant (%s)", async (granted) => {
  const previous = process.env.OAUTH_ANALYTICS_SCOPES;
  try {
    process.env.OAUTH_ANALYTICS_SCOPES = "youtube";
    jest.mocked(hasFeature).mockImplementation(async (_user, feature) => granted && feature === "POST_ANALYTICS");
    const response = await GET(new NextRequest("https://app.simplepost.social/api/connect/youtube"), {
      params: Promise.resolve({ platform: "youtube" }),
    });
    const scopes = new URL(response.headers.get("location")!).searchParams.get("scope")!.split(" ");
    expect(scopes).toContain("https://www.googleapis.com/auth/youtube.readonly");
    expect(scopes).not.toContain("https://www.googleapis.com/auth/yt-analytics.readonly");
    expect(scopes).not.toContain("https://www.googleapis.com/auth/youtube.force-ssl");
  } finally {
    if (previous === undefined) delete process.env.OAUTH_ANALYTICS_SCOPES;
    else process.env.OAUTH_ANALYTICS_SCOPES = previous;
  }
});

describe("default pilot OAuth scopes", () => {
  const originalEnv = process.env;
  const pilotScopes = [
    ["youtube", ["https://www.googleapis.com/auth/youtube.force-ssl"]],
    ["threads", ["threads_manage_insights", "threads_read_replies"]],
    ["facebook", ["read_insights", "pages_read_user_content", "pages_manage_engagement"]],
    ["instagram", ["instagram_business_manage_insights", "instagram_business_manage_comments"]],
    ["tiktok", ["video.list", "user.info.stats"]],
    ["x", ["like.read", "like.write"]],
    ["bluesky", []],
    ["linkedin", []],
  ] as const;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...originalEnv, NEXT_PUBLIC_APP_URL: "https://dev.simplepost.social" };
    delete process.env.OAUTH_ANALYTICS_SCOPES;
    delete process.env.SOCIAL_INBOX_OAUTH_PLATFORMS;
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it.each(pilotScopes)("adds the expected scopes on %s only with grants", async (platform, extra) => {
    const base = getPlatformOAuthConfig(platform)!.scope;
    const request = new NextRequest(`https://app.simplepost.social/api/connect/${platform}`);
    const params = { params: Promise.resolve({ platform }) };
    for (const granted of [false, true]) {
      jest.mocked(hasFeature).mockResolvedValue(granted);
      const response = await GET(request, params);
      expect(response.status).toBe(307);
      const destination = new URL(response.headers.get("location")!);
      const scope =
        platform === "bluesky"
          ? jest.mocked(pushBlueskyAuthorization).mock.lastCall?.[0].searchParams.get("scope")
          : destination.searchParams.get("scope");
      if (platform === "bluesky") expect(destination.searchParams.get("scope")).toBeNull();
      const separator = base.includes(",") ? "," : " ";
      expect(scope).toBe(granted ? [...base.split(separator), ...extra].join(separator) : base);
      if (granted && extra.length > 0) {
        expect(createOAuthState).toHaveBeenLastCalledWith(
          "user-1",
          platform,
          undefined,
          undefined,
          expect.objectContaining({ scope }),
          { workspaceId: undefined, reconnectAccountId: undefined },
        );
      }
    }
  });

  it.each([false, true])(
    "requests only regular TikTok scopes without the production setting (reconnect=%s)",
    async (reconnect) => {
      process.env.NEXT_PUBLIC_APP_URL = "https://app.simplepost.social";
      jest.mocked(hasFeature).mockResolvedValue(true);
      jest.mocked(getUserFeatures).mockResolvedValue(["POST_ANALYTICS", "SOCIAL_INBOX"]);
      jest.mocked(prisma.connectedAccount.findFirst).mockResolvedValue({ id: "account-1" } as never);
      const url = new URL("/api/connect/tiktok", process.env.NEXT_PUBLIC_APP_URL);
      if (reconnect) url.searchParams.set("reconnectAccountId", "account-1");

      const response = await GET(new NextRequest(url), { params: Promise.resolve({ platform: "tiktok" }) });

      expect(response.status).toBe(307);
      const { searchParams } = new URL(response.headers.get("location")!);
      expect(searchParams.get("scope")).toBe(getPlatformOAuthConfig("tiktok")?.scope);
      expect(searchParams.get("client_key")).toBe("client");
      expect(createOAuthState).toHaveBeenLastCalledWith("user-1", "tiktok", undefined, undefined, undefined, {
        workspaceId: undefined,
        reconnectAccountId: reconnect ? "account-1" : undefined,
      });
    },
  );

  it.each([false, true])("gates hosted TikTok analytics by platform (reconnect=%s)", async (reconnect) => {
    process.env.APP_ENV = "prod";
    jest.isolateModules(() => jest.requireActual("@/lib/config/hosted-production.cjs"));
    expect(process.env.OAUTH_ANALYTICS_SCOPES).toBe("facebook,instagram,threads,tiktok");

    const url = new URL("https://app.simplepost.social/api/connect/tiktok");
    if (reconnect) url.searchParams.set("reconnectAccountId", "account-1");
    jest.mocked(prisma.connectedAccount.findFirst).mockResolvedValue({ id: "account-1" } as never);
    const base = getPlatformOAuthConfig("tiktok")!.scope;
    for (const [granted, platforms, allowed] of [
      [false, [], false],
      [true, ["threads"], false],
      [true, ["tiktok"], true],
      [true, null, true],
    ] as const) {
      jest.mocked(hasFeature).mockImplementation(async (_, feature) => granted && feature === "POST_ANALYTICS");
      jest.mocked(getUserFeatures).mockResolvedValue(granted ? ["POST_ANALYTICS"] : []);
      if (granted) {
        jest.mocked(prisma.userFeature.findUnique).mockResolvedValueOnce({
          restrictPlatforms: platforms !== null,
          platforms: platforms ?? [],
        } as never);
      }

      const response = await GET(new NextRequest(url), { params: Promise.resolve({ platform: "tiktok" }) });
      expect(response.status).toBe(307);
      const scope = new URL(response.headers.get("location")!).searchParams.get("scope");
      expect(scope).toBe(allowed ? base + ",video.list,user.info.stats" : base);
      expect(jest.mocked(createOAuthState).mock.lastCall?.[4]?.analytics ?? false).toBe(allowed);
    }
  });

  it("requests only the extra scopes allowed for each feature and platform", async () => {
    jest.mocked(hasFeature).mockResolvedValue(true);
    jest.mocked(prisma.userFeature.findUnique).mockImplementation((async ({ where }) => ({
      restrictPlatforms: true,
      platforms: where.userId_feature?.feature === "POST_ANALYTICS" ? ["threads"] : ["instagram"],
    })) as typeof prisma.userFeature.findUnique);
    try {
      for (const [platform, expected, excluded] of [
        ["threads", "threads_manage_insights", "threads_read_replies"],
        ["instagram", "instagram_business_manage_comments", "instagram_business_manage_insights"],
      ]) {
        const response = await GET(new NextRequest(`https://app.simplepost.social/api/connect/${platform}`), {
          params: Promise.resolve({ platform }),
        });
        expect(response.status).toBe(307);
        const scopes = new URL(response.headers.get("location")!).searchParams.get("scope")?.split(/[ ,]+/);
        expect(scopes).toContain(expected);
        expect(scopes).not.toContain(excluded);
      }
    } finally {
      jest.mocked(prisma.userFeature.findUnique).mockReset();
    }
  });

  it("honors explicit empty settings for both sets of scopes", async () => {
    process.env.OAUTH_ANALYTICS_SCOPES = "";
    process.env.SOCIAL_INBOX_OAUTH_PLATFORMS = "";
    jest.mocked(hasFeature).mockResolvedValue(true);
    const response = await GET(new NextRequest("https://app.simplepost.social/api/connect/youtube"), {
      params: Promise.resolve({ platform: "youtube" }),
    });
    expect(new URL(response.headers.get("location")!).searchParams.get("scope")).toBe(
      getPlatformOAuthConfig("youtube")?.scope,
    );
  });
});

describe("YouTube inbox consent alongside analytics", () => {
  const originalEnv = process.env;
  const inboxRequest = new NextRequest("https://app.simplepost.social/api/connect/youtube?inboxAccountId=account-1");
  const params = { params: Promise.resolve({ platform: "youtube" }) };

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = {
      ...originalEnv,
      OAUTH_ANALYTICS_SCOPES: "youtube",
      SOCIAL_INBOX_OAUTH_PLATFORMS: "youtube",
    };
    jest.mocked(prisma.connectedAccount.findFirst).mockResolvedValue({ id: "account-1" } as never);
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it.each([false, true])("keeps the inbox and analytics scopes independent (analytics=%s)", async (analytics) => {
    jest.mocked(hasFeature).mockImplementation(async (_id, feature) => feature === "SOCIAL_INBOX" || analytics);
    const response = await GET(inboxRequest, params);
    expect(response.status).toBe(307);
    const scopes = new URL(response.headers.get("location")!).searchParams.get("scope")!.split(" ");
    expect(scopes).toEqual([
      "https://www.googleapis.com/auth/youtube.upload",
      "https://www.googleapis.com/auth/youtube.readonly",
      "https://www.googleapis.com/auth/youtube.force-ssl",
    ]);
    expect(hasFeature).toHaveBeenCalledWith("user-1", "SOCIAL_INBOX");
    expect(prisma.connectedAccount.findFirst).toHaveBeenCalledWith({
      where: { id: "account-1", userId: "user-1", platform: "youtube", workspaceId: null },
      select: { id: true },
    });
  });

  it("rejects inbox consent for an analytics-only user", async () => {
    jest.mocked(hasFeature).mockImplementation(async (_id, feature) => feature === "POST_ANALYTICS");

    const response = await GET(inboxRequest, params);

    expect(response.status).toBe(403);
    expect(response.headers.get("location")).toBeNull();
    expect(prisma.connectedAccount.findFirst).not.toHaveBeenCalled();
  });
});

describe("TikTok connection rollout", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    mockEngaged.mockResolvedValue([]);
    jest.mocked(createOAuthState).mockReturnValue("signed-state");
    jest.mocked(hasFeature).mockResolvedValue(false);
    jest.mocked(getUserFeatures).mockResolvedValue([]);
  });

  it("keeps the existing TikTok OAuth request for users without a grant", async () => {
    const response = await GET(
      new NextRequest("https://app.simplepost.social/api/connect/tiktok?reconnectAccountId=account-1"),
      { params: Promise.resolve({ platform: "tiktok" }) },
    );

    expect(response.status).toBe(307);
    const { searchParams } = new URL(response.headers.get("location")!);
    expect(searchParams.get("client_id")).toBe("client");
    expect(searchParams.get("client_key")).toBe("client");
    expect(searchParams.get("scope")).toBe(getPlatformOAuthConfig("tiktok")?.scope);
    expect(searchParams.has("disable_auto_auth")).toBe(false);
    expect(prisma.connectedAccount.findFirst).not.toHaveBeenCalled();
    expect(createOAuthState).toHaveBeenCalledWith("user-1", "tiktok", undefined, undefined, undefined, {
      workspaceId: undefined,
      reconnectAccountId: undefined,
    });
  });

  it("uses the new request for a reconnect with an Analytics grant", async () => {
    jest.mocked(getUserFeatures).mockResolvedValue(["POST_ANALYTICS"]);
    jest.mocked(prisma.connectedAccount.findFirst).mockResolvedValue({ id: "account-1" } as never);
    const response = await GET(
      new NextRequest("https://app.simplepost.social/api/connect/tiktok?reconnectAccountId=account-1"),
      { params: Promise.resolve({ platform: "tiktok" }) },
    );

    expect(response.status).toBe(307);
    const { searchParams } = new URL(response.headers.get("location")!);
    expect(searchParams.has("client_id")).toBe(false);
    expect(searchParams.get("client_key")).toBe("client");
    expect(searchParams.get("disable_auto_auth")).toBe("1");
    expect(prisma.connectedAccount.findFirst).toHaveBeenCalledWith({
      where: { userId: "user-1", id: "account-1", workspaceId: null, platform: "tiktok" },
      select: { id: true },
    });
    expect(createOAuthState).toHaveBeenCalledWith("user-1", "tiktok", undefined, undefined, undefined, {
      workspaceId: undefined,
      reconnectAccountId: "account-1",
    });
  });
});

it.each([true, false])("adds the Threads search permission only with advanced engagement (%s)", async (engaged) => {
  jest.mocked(hasFeature).mockResolvedValue(true);
  mockEngaged.mockResolvedValueOnce(engaged ? ["threads"] : []);
  const response = await GET(new NextRequest("https://app.simplepost.social/api/connect/threads"), {
    params: Promise.resolve({ platform: "threads" }),
  });
  const scope = new URL(response.headers.get("location")!).searchParams.get("scope")!;
  expect(scope.split(",").includes("threads_profile_discovery")).toBe(engaged);
  expect(scope.split(",").includes("threads_keyword_search")).toBe(engaged);
});
