import { getAccountConnectionLinks } from "@/lib/mcp/connect-guidance";
import { createPostSchema as mcp } from "@/lib/mcp/tools/posts";
import { analyticsRefreshRequestSchema } from "@/lib/post-analytics/schemas";
import { buildPostOptions } from "@/lib/posting/credentials";
import { inboxQuerySchema, inboxRefreshSchema } from "@/lib/social/schemas";
import { validatePostContent } from "@/lib/validation/post-content-validation";
import { createPostSchema as rest } from "@/lib/validations/posts";
import type { ConnectedAccount } from "@/types";

it("accepts Misskey in hosted posting, analytics and inbox requests", () => {
  const accountOptions = { account: { visibility: "home", spoilerText: "Spoilers", sensitive: true, localOnly: true } };
  const input = { message: "Review", accountIds: ["account"], postingMode: "draft", accountOptions };
  for (const schema of [mcp, rest]) expect(schema.parse(input).accountOptions).toEqual(accountOptions);
  for (const schema of [analyticsRefreshRequestSchema, inboxQuerySchema, inboxRefreshSchema])
    expect(schema.parse({ platforms: ["misskey"] })).toMatchObject({ platforms: ["misskey"] });
  expect(getAccountConnectionLinks("user").find((link) => link.platform === "misskey")?.connectionType).toBe("manual");
});

it("protects the configured server and validates the note length", () => {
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
    platform: "misskey",
    accessToken: "saved",
    tokenMetadata: { instanceUrl },
  } satisfies ConnectedAccount;
  const accountOptions = {
    account: { visibility: "followers", spoilerText: "News", credentials: { instanceUrl: "https://another.example" } },
  };
  expect(buildPostOptions(account, accountOptions).misskey).toEqual({
    visibility: "followers",
    spoilerText: "News",
    credentials: { instanceUrl, accessToken: "saved" },
  });
  const result = validatePostContent({ accounts: [account], message: "a".repeat(3001), media: [], accountOptions });
  expect(result.results[0].errors).toContainEqual(
    expect.objectContaining({ platform: "misskey", code: "text_too_long" }),
  );
});

it("checks each Misskey thread segment, including account overrides", () => {
  const results = validatePostContent({
    accounts: [{ id: "a", platform: "misskey" }],
    message: "Hello",
    media: [],
    accountOverrides: { a: { thread: [{ message: "x".repeat(3001) }] } },
  });
  expect(results.summary.errors).toEqual([expect.objectContaining({ platform: "misskey", code: "text_too_long" })]);
});
