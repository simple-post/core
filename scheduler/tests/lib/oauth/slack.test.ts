import { getPlatformOAuthConfig } from "@/lib/oauth/config";
import { exchangeCodeForToken } from "@/lib/oauth/token-exchange";
import { enabledInboxScopes } from "@/lib/social/permissions";

const config = getPlatformOAuthConfig("slack")!;
const redirect = "https://simplepost.example/api/connect/callback/slack";
const response = {
  ok: true,
  access_token: "xoxb-fake",
  token_type: "bot",
  team: { id: "T123ABC" },
  authed_user: { id: "U123ABC", access_token: "xoxp-not-saved" },
  bot_user_id: "U333ABC",
  scope: config.scope,
};
afterEach(() => {
  jest.restoreAllMocks();
});
it("exchanges the code using HTTP Basic and discards any installer credentials", async () => {
  const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(Response.json(response));
  const token = await exchangeCodeForToken("slack", "code", redirect);
  expect(token).toEqual({
    teamId: "T123ABC",
    installerId: "U123ABC",
    botUserId: "U333ABC",
    access_token: "xoxb-fake",
    scope: config.scope,
  });
  expect(fetchMock).toHaveBeenCalledWith(
    "https://slack.com/api/oauth.v2.access",
    expect.objectContaining({
      method: "POST",
      redirect: "error",
      cache: "no-store",
      headers: expect.objectContaining({ Authorization: expect.stringMatching(/^Basic /u) }),
    }),
  );
  expect(String(fetchMock.mock.calls[0][1]?.body)).toBe(
    new URLSearchParams({ code: "code", redirect_uri: redirect }).toString(),
  );
  expect(enabledInboxScopes("slack")).toEqual(["channels:history", "groups:history", "reactions:write"]);
});
it.each([
  { ok: false },
  { scope: "chat:write" },
  { is_enterprise_install: true },
  { refresh_token: "xoxe-rotating" },
  { token_type: "user" },
  { access_token: "xoxp-user" },
])("rejects a partial or unsupported Slack installation %j", async (fields) => {
  jest.spyOn(global, "fetch").mockResolvedValue(Response.json({ ...response, ...fields }));
  await expect(exchangeCodeForToken("slack", "code", redirect)).rejects.toThrow("workspace installation");
});
