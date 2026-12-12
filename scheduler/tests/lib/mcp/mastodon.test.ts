import { getAccountConnectionLinks } from "@/lib/mcp/connect-guidance";
import { createPostSchema as mcp } from "@/lib/mcp/tools/posts";
import { analyticsRefreshRequestSchema } from "@/lib/post-analytics/schemas";
import { buildPostOptions } from "@/lib/posting/credentials";
import { inboxQuerySchema, inboxRefreshSchema } from "@/lib/social/schemas";
import { validatePostContent } from "@/lib/validation/post-content-validation";
import { createPostSchema as rest } from "@/lib/validations/posts";
import type { ConnectedAccount } from "@/types";

it("accepts Mastodon in hosted posting, analytics and inbox requests", () => {
  const accountOptions = { account: { visibility: "unlisted", spoilerText: "Spoilers", sensitive: true } };
  const input = { message: "Review", accountIds: ["account"], postingMode: "draft", accountOptions };
  for (const schema of [mcp, rest]) expect(schema.parse(input).accountOptions).toEqual(accountOptions);
  for (const schema of [analyticsRefreshRequestSchema, inboxQuerySchema, inboxRefreshSchema])
    expect(schema.parse({ platforms: ["mastodon"] })).toMatchObject({ platforms: ["mastodon"] });
  expect(getAccountConnectionLinks("user").find((link) => link.platform === "mastodon")?.connectionType).toBe("manual");
});

it("protects the configured server and validates the final content warning", () => {
  const instanceUrl = "https://social.example";
  const account = {
    id: "account",
    userId: "user",
    platformAccountId: instanceUrl + "#9",
    username: "ada@social.example",
    displayName: "Ada",
    profilePicture: null,
    email: null,
    tokenType: null,
    refreshToken: null,
    expiresAt: null,
    scope: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    platform: "mastodon",
    accessToken: "saved",
    tokenMetadata: { instanceUrl },
  } satisfies ConnectedAccount;
  const accountOptions = {
    account: { visibility: "private", spoilerText: "News", credentials: { instanceUrl: "https://another.example" } },
  };
  expect(buildPostOptions(account, accountOptions).mastodon).toEqual({
    visibility: "private",
    spoilerText: "News",
    credentials: { instanceUrl, accessToken: "saved" },
  });
  const result = validatePostContent({ accounts: [account], message: "a".repeat(499), media: [], accountOptions });
  expect(result.results[0].errors).toContainEqual(
    expect.objectContaining({ platform: "mastodon", code: "text_too_long" }),
  );
});

it("checks each Mastodon thread segment, including account overrides", () => {
  const results = validatePostContent({
    accounts: [{ id: "a", platform: "mastodon" }],
    message: "Hello",
    media: [],
    accountOverrides: { a: { thread: [{ message: "x".repeat(501) }] } },
  });
  expect(results.summary.errors).toEqual([expect.objectContaining({ platform: "mastodon", code: "text_too_long" })]);
});
