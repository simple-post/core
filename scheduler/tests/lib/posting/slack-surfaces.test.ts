import { getAccountConnectionLinks } from "@/lib/mcp/connect-guidance";
import { refreshAnalyticsSchema } from "@/lib/mcp/tools/analytics";
import { showPostPreview } from "@/lib/mcp/tools/post-preview-ui";
import { buildPostOptions } from "@/lib/posting/credentials";
import { prisma } from "@/lib/prisma";
import { inboxQuerySchema, inboxRefreshSchema } from "@/lib/social/schemas";
import type { ConnectedAccount } from "@/types";

it("connects Slack via browser handoff and accepts its filters on MCP and REST", () => {
  process.env.NEXT_PUBLIC_APP_URL = "https://app.example.org";
  const link = getAccountConnectionLinks("user").find((entry) => entry.platform === "slack");
  expect(link?.connectionType).toBe("oauth");
  expect(link?.url).toContain("platform=slack");
  for (const schema of [refreshAnalyticsSchema, inboxRefreshSchema, inboxQuerySchema])
    expect(schema.parse({ platforms: ["slack"] })).toMatchObject({ platforms: ["slack"] });
});
it("binds the Slack destination and secret to the stored account", () => {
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
    platform: "slack",
    platformAccountId: "T123ABC:C123ABC:public",
    accessToken: "test-key",
    username: "release",
    tokenMetadata: {
      teamId: "T123ABC",
      channelId: "C123ABC",
      isPrivate: false,
      botUserId: "U111111",
      installerId: "U222222",
    },
  };
  const opts = buildPostOptions(account, { saved: { credentials: { accessToken: "untrusted" } } });
  expect(opts.slack?.credentials).toEqual({
    botToken: "test-key",
    teamId: "T123ABC",
    channelId: "C123ABC",
    isPrivate: false,
    botUserId: "U111111",
    installerId: "U222222",
  });
  expect(() => buildPostOptions({ ...account, platformAccountId: "T123ABC:C123ABC:private" }, {})).toThrow("Reconnect");
});

it("previews public and private destinations independently in MCP", async () => {
  const accounts = ["Public", "Private"].map((displayName, index) => ({
    id: "account-" + index,
    displayName,
    platform: "slack",
    username: null,
    profilePicture: null,
  }));
  const finder = jest.spyOn(prisma.connectedAccount, "findMany").mockResolvedValue(accounts as never);
  try {
    const output = await showPostPreview("user", {
      accountIds: accounts.map((a) => a.id),
      message: "Public announcement",
      accountOverrides: { "account-1": { message: "Private announcement" } },
      thread: [{ message: "Reply here" }],
    });
    expect(output.previews.map((p) => [p.accountLabel, p.data.message, p.data.thread[0].message])).toEqual([
      ["Public", "Public announcement", "Reply here"],
      ["Private", "Private announcement", "Reply here"],
    ]);
  } finally {
    finder.mockRestore();
  }
});
