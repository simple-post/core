import { getAccountPlatformConfig, getAccountPlatformOptions } from "../../src/lib/account/platforms.js";
import { getAuthProvider } from "../../src/lib/auth/registry.js";

test("the CLI retains the legacy account label without offering YouTube OAuth", () => {
  expect(getAccountPlatformConfig("youtube").displayName).toBe("YouTube");
  expect(getAccountPlatformConfig("youtube").oauthApp).toBeUndefined();
  expect(getAccountPlatformOptions().map((option) => option.value)).not.toContain("youtube");
  expect(() => getAuthProvider("youtube")).toThrow("YOUTUBE_NOT_SUPPORTED");
});
