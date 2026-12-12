import { verifyVimeoAccount } from "@simple-post/sdk";

import { getAccountConnectionLinks } from "@/lib/mcp/connect-guidance";
import {
  getPlatformOAuthConfig,
  exchangeCodeForToken,
  handlePlatformCallback,
  type CallbackContext,
} from "@/lib/oauth";
import { upsertConnectedAccount } from "@/lib/oauth/upsert";
import { analyticsRefreshRequestSchema } from "@/lib/post-analytics/schemas";
import { buildPostOptions } from "@/lib/posting/credentials";
import { enabledInboxScopes } from "@/lib/social/permissions";
import { inboxQuerySchema, inboxRefreshSchema } from "@/lib/social/schemas";
import { createPostSchema } from "@/lib/validations/posts";

jest.mock("@simple-post/sdk", () => ({
  ...jest.requireActual("@simple-post/sdk"),
  verifyVimeoAccount: jest.fn(),
}));
jest.mock("@/lib/oauth/upsert", () => ({ upsertConnectedAccount: jest.fn() }));

const credentials = { accessToken: "private-token" };
const ctx: CallbackContext = {
  platform: "vimeo",
  baseURL: "https://simplepost.example",
  userId: "owner",
  workspaceId: "team",
  ...credentials,
  tokenData: { access_token: credentials.accessToken },
  tokenMetadata: null,
  scope: "public private upload edit interact",
  refreshToken: null,
  expiresIn: undefined,
};

beforeEach(() => {
  jest.clearAllMocks();
  jest
    .mocked(verifyVimeoAccount)
    .mockResolvedValue({ id: "42", name: "Team", scope: "public private upload edit interact" });
});
afterEach(() => jest.restoreAllMocks());

it("hands off to Vimeo OAuth with a separate Inbox permission and uses Basic auth only at token exchange", async () => {
  const link = getAccountConnectionLinks("owner").find((item) => item.platform === "vimeo");
  expect(link?.connectionType).toBe("oauth");
  expect(getPlatformOAuthConfig("vimeo")).toMatchObject({
    authUrl: "https://api.vimeo.com/oauth/authorize",
    scope: "public private upload edit",
    requiresBasicAuth: true,
  });
  expect(enabledInboxScopes("vimeo")).toEqual(["interact"]);
  const request = jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(
      Response.json({ access_token: "private-token", user: { uri: "/users/1" }, scope: ctx.scope }),
    );
  const redirectUri = ctx.baseURL + "/api/connect/callback/vimeo";
  const exchange = await exchangeCodeForToken("vimeo", "code", redirectUri);
  expect(exchange).toEqual({ access_token: "private-token", scope: ctx.scope });
  expect(request).toHaveBeenCalledWith(
    "https://api.vimeo.com/oauth/access_token",
    expect.objectContaining({
      method: "POST",
      redirect: "error",
      headers: expect.objectContaining({ Authorization: expect.stringMatching(/^Basic /u) }),
    }),
  );
  expect(Object.fromEntries(request.mock.calls[0][1]?.body as URLSearchParams)).toEqual({
    code: "code",
    redirect_uri: redirectUri,
    grant_type: "authorization_code",
  });
});

it("stores only the verified Vimeo account for that workspace", async () => {
  const response = await handlePlatformCallback(ctx);
  expect(response.headers.get("location")).toBe("https://simplepost.example/accounts?success=true&platform=vimeo");
  expect(verifyVimeoAccount).toHaveBeenCalledWith(credentials.accessToken);
  expect(upsertConnectedAccount).toHaveBeenCalledWith(
    expect.objectContaining({
      userId: "owner",
      workspaceId: "team",
      platform: "vimeo",
      platformAccountId: "42",
      accessToken: "private-token",
      scope: "public private upload edit interact",
    }),
  );
});

it("rejects mismatched Inbox identities, insufficient grants and unverified tokens before storing secrets", async () => {
  const mismatch = await handlePlatformCallback({ ...ctx, inboxIdentity: "5" });
  expect(mismatch.headers.get("location")).toContain("connection=account");
  jest
    .mocked(verifyVimeoAccount)
    .mockResolvedValueOnce({ id: "42", name: "Team", scope: "public private upload edit" });
  const denied = await handlePlatformCallback({ ...ctx, inboxIdentity: "42" });
  expect(denied.headers.get("location")).toContain("connection=permissions");
  jest.mocked(verifyVimeoAccount).mockRejectedValueOnce(new Error("secret"));
  await expect(handlePlatformCallback(ctx)).rejects.toMatchObject({ code: "profile_fetch_failed" });
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
});

it("uses the connected account for scheduler posting even if a caller injects credentials", () => {
  const payload = createPostSchema.parse({
    message: "Thanks!",
    accountIds: ["a"],
    postingMode: "now",
    accountOptions: { a: { privacyStatus: "unlisted", title: "My video", credentials: { accessToken: "injected" } } },
  });
  const options = buildPostOptions(
    {
      id: "a",
      platform: "vimeo",
      accessToken: "private-token",
      tokenMetadata: null,
    } as unknown as Parameters<typeof buildPostOptions>[0],
    payload.accountOptions,
  );
  expect(options.vimeo).toEqual({ credentials, privacyStatus: "unlisted", title: "My video" });
  expect(analyticsRefreshRequestSchema.parse({ platforms: ["vimeo"] })).toEqual({ platforms: ["vimeo"] });
  expect(inboxQuerySchema.parse({ platform: "vimeo" })).toEqual({ platform: "vimeo" });
  expect(inboxRefreshSchema.parse({ platforms: ["vimeo"] })).toEqual({ platforms: ["vimeo"] });
});
