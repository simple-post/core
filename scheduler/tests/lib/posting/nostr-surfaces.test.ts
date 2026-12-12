import { getAccountConnectionLinks } from "@/lib/mcp/connect-guidance";
import { refreshAnalyticsSchema } from "@/lib/mcp/tools/analytics";
import { buildPostOptions } from "@/lib/posting/credentials";
import { inboxQuerySchema, inboxRefreshSchema } from "@/lib/social/schemas";
import type { ConnectedAccount } from "@/types";

it("connects Nostr via browser handoff and accepts its filters on MCP and REST", () => {
  process.env.NEXT_PUBLIC_APP_URL = "https://app.example.org";
  const link = getAccountConnectionLinks("user").find((entry) => entry.platform === "nostr");
  expect(link?.connectionType).toBe("manual");
  expect(link?.url).toContain("platform=nostr");
  for (const schema of [refreshAnalyticsSchema, inboxRefreshSchema, inboxQuerySchema])
    expect(schema.parse({ platforms: ["nostr"] })).toMatchObject({ platforms: ["nostr"] });
});
it("binds the Nostr destination and secret to the stored account", () => {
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
    platform: "nostr",
    platformAccountId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    accessToken: "test-key",
    username: "alice",
    tokenMetadata: { relays: ["wss://relay.example/"] },
  };
  const opts = buildPostOptions(account, { saved: { credentials: { accessToken: "untrusted" } } });
  expect(opts.nostr?.credentials).toEqual({
    accessToken: "test-key",
    publicKey: account.platformAccountId,
    relays: ["wss://relay.example/"],
  });
});
