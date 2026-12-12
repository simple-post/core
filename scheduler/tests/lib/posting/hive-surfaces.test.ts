import { getAccountConnectionLinks } from "@/lib/mcp/connect-guidance";
import { refreshAnalyticsSchema } from "@/lib/mcp/tools/analytics";
import { buildPostOptions } from "@/lib/posting/credentials";
import { inboxQuerySchema, inboxRefreshSchema } from "@/lib/social/schemas";
import type { ConnectedAccount } from "@/types";

it("connects Hive via browser handoff and accepts its filters on MCP and REST", () => {
  process.env.NEXT_PUBLIC_APP_URL = "https://app.example.org";
  const link = getAccountConnectionLinks("user").find((entry) => entry.platform === "hive");
  expect(link?.connectionType).toBe("manual");
  expect(link?.url).toContain("platform=hive");
  for (const schema of [refreshAnalyticsSchema, inboxRefreshSchema, inboxQuerySchema])
    expect(schema.parse({ platforms: ["hive"] })).toMatchObject({ platforms: ["hive"] });
});
it("binds the Hive destination and secret to the stored account", () => {
  const account: ConnectedAccount = {
    userId: "user",
    refreshToken: null,
    tokenType: null,
    expiresAt: null,
    scope: null,
    displayName: null,
    email: null,
    profilePicture: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    id: "saved",
    platform: "hive",
    platformAccountId: "author",
    accessToken: "test-key",
    username: "author",
    tokenMetadata: null,
  };
  const opts = buildPostOptions(account, {
    saved: { title: "Title", credentials: { username: "other", postingKey: "untrusted" } },
  });
  expect(opts.hive).toEqual({ title: "Title", credentials: { username: "author", postingKey: "test-key" } });
});
