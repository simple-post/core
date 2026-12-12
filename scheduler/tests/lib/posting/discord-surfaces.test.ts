import { getAccountConnectionLinks } from "@/lib/mcp/connect-guidance";
import { refreshAnalyticsSchema } from "@/lib/mcp/tools/analytics";
import { buildPostOptions } from "@/lib/posting/credentials";
import { inboxQuerySchema, inboxRefreshSchema } from "@/lib/social/schemas";
import type { ConnectedAccount } from "@/types";

it("connects Discord via browser handoff and accepts its filters on MCP and REST", () => {
  process.env.NEXT_PUBLIC_APP_URL = "https://app.example.org";
  const link = getAccountConnectionLinks("user").find((entry) => entry.platform === "discord");
  expect(link?.connectionType).toBe("manual");
  expect(link?.url).toContain("platform=discord");
  for (const schema of [refreshAnalyticsSchema, inboxRefreshSchema, inboxQuerySchema])
    expect(schema.parse({ platforms: ["discord"] })).toMatchObject({ platforms: ["discord"] });
});
it("binds the Discord destination and secret to the stored account", () => {
  const account = {
    id: "saved",
    platform: "discord",
    platformAccountId: "111111111111111111",
    accessToken: "test-key",
    username: "alice",
    tokenMetadata: {},
  } as ConnectedAccount;
  const opts = buildPostOptions(account, { saved: { credentials: { accessToken: "untrusted" } } });
  expect(opts.discord?.credentials).toEqual({ botToken: "test-key", channelId: "111111111111111111" });
});
