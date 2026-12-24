import { getPlatformOAuthConfig } from "@/lib/oauth/config";

const originalEnv = process.env;

beforeEach(() => {
  process.env = { ...originalEnv };
  delete process.env.NATIVE_POST_HISTORY_LINKEDIN_ENABLED;
  delete process.env.NATIVE_POST_HISTORY_OAUTH_SCOPES;
});

afterEach(() => {
  process.env = originalEnv;
});

test("disabled LinkedIn history suppresses its read scopes even if they were previously configured", () => {
  process.env.NATIVE_POST_HISTORY_OAUTH_SCOPES = "r_member_social,r_organization_social,video.list";
  expect(getPlatformOAuthConfig("linkedin", true)?.scope).toBe("openid profile email w_member_social");
  expect(getPlatformOAuthConfig("tiktok", true)?.scope.split(",")).toContain("video.list");
});

test("enabling LinkedIn history requests only explicitly approved scopes", () => {
  process.env.NATIVE_POST_HISTORY_LINKEDIN_ENABLED = "true";
  expect(getPlatformOAuthConfig("linkedin", true)?.scope).toBe("openid profile email w_member_social");
  process.env.NATIVE_POST_HISTORY_OAUTH_SCOPES = "r_organization_social";
  expect(getPlatformOAuthConfig("linkedin", true)?.scope.split(" ")).toEqual([
    "openid",
    "profile",
    "email",
    "w_member_social",
    "r_organization_social",
  ]);
  expect(getPlatformOAuthConfig("tiktok", true)?.scope.split(",")).not.toContain("video.list");
});
it("skips optional scopes without a grant", () => {
  process.env.NATIVE_POST_HISTORY_OAUTH_SCOPES = "video.list";
  expect(getPlatformOAuthConfig("tiktok")?.scope).not.toContain("video.list");
});
