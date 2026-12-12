import { getAccountConnectionLinks } from "@/lib/mcp/connect-guidance";
import { refreshAnalyticsSchema } from "@/lib/mcp/tools/analytics";
import { buildPostOptions } from "@/lib/posting/credentials";
import { inboxQuerySchema, inboxRefreshSchema } from "@/lib/social/schemas";
import type { ConnectedAccount } from "@/types";

it("connects Steem via browser handoff and accepts its filters on MCP and REST", () => {
  process.env.NEXT_PUBLIC_APP_URL = "https://app.example.org";
  const link = getAccountConnectionLinks("user").find((entry) => entry.platform === "steem");
  expect(link?.connectionType).toBe("manual");
  expect(link?.url).toContain("platform=steem");
  for (const schema of [refreshAnalyticsSchema, inboxRefreshSchema, inboxQuerySchema])
    expect(schema.parse({ platforms: ["steem"] })).toMatchObject({ platforms: ["steem"] });
});
it("binds the Steem destination and secret to the stored account", () => {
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
    platform: "steem",
    platformAccountId: "author",
    accessToken: "test-key",
    username: "author",
    tokenMetadata: null,
  };
  const opts = buildPostOptions(account, {
    saved: { title: "Title", tags: ["travel"], credentials: { username: "other", postingKey: "untrusted" } },
  });
  const wrongAccount = buildPostOptions({ ...account, username: "other" }, {});
  expect(wrongAccount.steem?.credentials?.username).toBeUndefined();
  expect(opts.steem).toEqual({
    title: "Title",
    tags: ["travel"],
    credentials: { username: "author", postingKey: "test-key" },
  });
});
