import { getAccountConnectionLinks } from "@/lib/mcp/connect-guidance";
import { refreshAnalyticsSchema } from "@/lib/mcp/tools/analytics";
import { buildPostOptions } from "@/lib/posting/credentials";
import { inboxQuerySchema, inboxRefreshSchema } from "@/lib/social/schemas";
import type { ConnectedAccount } from "@/types";

it("connects Lemmy via browser handoff and accepts its filters on MCP and REST", () => {
  process.env.NEXT_PUBLIC_APP_URL = "https://app.example.org";
  const link = getAccountConnectionLinks("user").find((entry) => entry.platform === "lemmy");
  expect(link?.connectionType).toBe("manual");
  expect(link?.url).toContain("platform=lemmy");
  for (const schema of [refreshAnalyticsSchema, inboxRefreshSchema, inboxQuerySchema])
    expect(schema.parse({ platforms: ["lemmy"] })).toMatchObject({ platforms: ["lemmy"] });
});
it("binds the Lemmy destination and secret to the stored account", () => {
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
    platform: "lemmy",
    platformAccountId: "https://home.example#5/19",
    accessToken: "test-key",
    username: "author@home.example",
    tokenMetadata: {
      instanceUrl: "https://home.example",
      community: "news@home.example",
      communityId: 19,
      personId: 5,
      apiVersion: "v3",
    },
  };
  const opts = buildPostOptions(account, { saved: { credentials: { accessToken: "untrusted" } } });
  expect(opts.lemmy?.credentials).toEqual({
    instanceUrl: "https://home.example",
    community: "news@home.example",
    communityId: 19,
    personId: 5,
    apiVersion: "v3",
    accessToken: "test-key",
  });
});
