import { handleWordPressCallback } from "@/lib/oauth/callbacks/wordpress";
import { upsertConnectedAccount } from "@/lib/oauth/upsert";
import { buildPostOptions } from "@/lib/posting/credentials";
import { inboxQuerySchema, inboxRefreshSchema } from "@/lib/social/schemas";
import type { ConnectedAccount } from "@/types";

jest.mock("@/lib/oauth/upsert", () => ({ upsertConnectedAccount: jest.fn() }));

const context = {
  userId: "user",
  workspaceId: "team",
  reconnectAccountId: "account",
  platform: "wordpress",
  baseURL: "https://simplepost.example",
  tokenData: { blog_id: 8 },
  accessToken: "example-token",
  refreshToken: null,
  expiresIn: undefined,
  scope: "sites posts taxonomy media",
  tokenMetadata: null,
};
const site = {
  ID: 8,
  name: "Travel notes",
  URL: "https://example.wordpress.com",
  capabilities: { publish_posts: true },
};
const response = (data: unknown) => new Response(JSON.stringify(data));
let request: jest.SpiedFunction<typeof fetch>;
beforeEach(() => {
  jest.clearAllMocks();
  request = jest.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected request"));
});
afterEach(() => request.mockRestore());

it("connects exactly the authorized site and preserves workspace and reconnect constraints", async () => {
  request.mockResolvedValueOnce(response(site));
  const result = await handleWordPressCallback(context);
  expect(result.headers.get("location")).toBe("https://simplepost.example/accounts?success=true&platform=wordpress");
  expect(request).toHaveBeenCalledTimes(1);
  expect(upsertConnectedAccount).toHaveBeenCalledWith(
    expect.objectContaining({
      platformAccountId: "8",
      username: "example.wordpress.com",
      displayName: site.name,
      workspaceId: "team",
      reconnectAccountId: "account",
      expiresAt: null,
    }),
  );
});
it("distinguishes the connected WordPress user from the site on Inbox consent", async () => {
  request
    .mockResolvedValueOnce(response(site))
    .mockResolvedValueOnce(response({ ID: 55, email: "private@example.com" }));
  await handleWordPressCallback({ ...context, scope: context.scope + " comments users", inboxIdentity: "8" });
  expect(upsertConnectedAccount).toHaveBeenCalledWith(
    expect.objectContaining({ platformAccountId: "8", tokenMetadata: { wordPressUserId: "55" } }),
  );
});
it("refuses a different site on Inbox reconnect and rejects sites without publishing rights", async () => {
  request
    .mockResolvedValueOnce(response(site))
    .mockResolvedValueOnce(response({ ...site, capabilities: { publish_posts: false } }));
  const redirect = await handleWordPressCallback({ ...context, inboxIdentity: "78" });
  expect(redirect.headers.get("location")).toContain("/inbox?connection=account");
  await expect(handleWordPressCallback(context)).rejects.toMatchObject({ code: "profile_fetch_failed" });
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
});
it("uses server credentials for hosted posts and accepts WordPress in REST and MCP Inbox filters", () => {
  const account = { id: "wp", platform: "wordpress", platformAccountId: "8", accessToken: "real" } as ConnectedAccount;
  expect(
    buildPostOptions(account, {
      wp: {
        bodyFormat: "markdown",
        title: "Title",
        tags: ["music"],
        credentials: { siteId: "999", accessToken: "fake" },
      },
    }),
  ).toEqual({
    wordpress: {
      bodyFormat: "markdown",
      title: "Title",
      tags: ["music"],
      credentials: { siteId: "8", accessToken: "real" },
    },
  });
  expect(inboxQuerySchema.parse({ platform: "wordpress" })).toEqual({ platform: "wordpress" });
  expect(inboxRefreshSchema.parse({ platforms: ["wordpress"] })).toEqual({ platforms: ["wordpress"] });
});
