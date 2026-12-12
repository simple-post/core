import { getAccountConnectionLinks } from "@/lib/mcp/connect-guidance";
import { refreshAnalyticsSchema } from "@/lib/mcp/tools/analytics";
import { buildPostOptions } from "@/lib/posting/credentials";
import { inboxQuerySchema, inboxRefreshSchema } from "@/lib/social/schemas";
import type { ConnectedAccount } from "@/types";

it("connects Discourse via browser handoff and accepts its filters on MCP and REST", () => {
  process.env.NEXT_PUBLIC_APP_URL = "https://app.example.org";
  const link = getAccountConnectionLinks("user").find((entry) => entry.platform === "discourse");
  expect(link?.connectionType).toBe("manual");
  expect(link?.url).toContain("platform=discourse");
  for (const schema of [refreshAnalyticsSchema, inboxRefreshSchema, inboxQuerySchema])
    expect(schema.parse({ platforms: ["discourse"] })).toMatchObject({ platforms: ["discourse"] });
});
it("binds the Discourse destination and secret to the stored account", () => {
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
    platform: "discourse",
    platformAccountId: "111111111111111111",
    accessToken: "test-key",
    username: "alice",
    tokenMetadata: { instanceUrl: "https://forum.example.org", categoryId: 7 },
  };
  const opts = buildPostOptions(account, { saved: { credentials: { accessToken: "untrusted" } } });
  expect(opts.discourse?.credentials).toEqual({
    instanceUrl: "https://forum.example.org",
    apiKey: "test-key",
    categoryId: 7,
    username: "alice",
  });
});
