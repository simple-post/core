import { createElement, type ComponentProps } from "react";

import { renderToStaticMarkup } from "react-dom/server";

import { OAuthConsent } from "@/app/oauth/authorize/oauth-consent";
import OAuthAuthorizePage from "@/app/oauth/authorize/page";
import { AuthorizePage } from "@/components/authorize-page";
import { auth } from "@/lib/auth/auth";
import { hasFeature } from "@/lib/features";

jest.mock("next/headers", () => ({ headers: async () => new Headers() }));
jest.mock("@/lib/auth/auth", () => ({ auth: { api: { getSession: jest.fn().mockResolvedValue(null) } } }));
jest.mock("@/lib/features", () => ({ hasFeature: jest.fn() }));

jest.mock("@/components/authorize-page", () => ({ AuthorizePage: jest.fn(() => null) }));

function renderConfig(props: ComponentProps<typeof OAuthConsent>) {
  renderToStaticMarkup(createElement(OAuthConsent, props));
  return jest.mocked(AuthorizePage).mock.lastCall![0].config;
}

afterEach(() => {
  jest.clearAllMocks();
  jest.restoreAllMocks();
  delete process.env.MUSE_OAUTH_CLIENT_IDS;
});

it.each(["chatgpt-client", "claude-client", "cursor-client", undefined, ["muse-client", "other"]])(
  "does not show the read-only choice for an unapproved or invalid client: %j",
  async (client_id) => {
    process.env.MUSE_OAUTH_CLIENT_IDS = "muse-client";
    const page = await OAuthAuthorizePage({ searchParams: Promise.resolve({ client_id, platform: "muse" }) });
    expect(page.props.allowReadOnly).toBe(false);
    const config = renderConfig(page.props);
    expect(config.allowReadOnly).toBe(false);
    expect(config.additionalPermissions).toBeUndefined();
  },
);

it("enables the choice only for a deployment-approved Muse OAuth client ID", async () => {
  process.env.MUSE_OAUTH_CLIENT_IDS = "muse-client";
  const page = await OAuthAuthorizePage({ searchParams: Promise.resolve({ client_id: "muse-client" }) });
  expect(page.props.allowReadOnly).toBe(true);
});

it("leaves all clients on the original UI when the allowlist is unset", async () => {
  delete process.env.MUSE_OAUTH_CLIENT_IDS;
  const page = await OAuthAuthorizePage({ searchParams: Promise.resolve({ client_id: "muse-client" }) });
  expect(page.props.allowReadOnly).toBe(false);
});

it.each(["read_only", "read_write"] as const)(
  "submits the user's %s choice while preserving the OAuth request",
  async (mode) => {
    const fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}"));
    const config = renderConfig({ allowReadOnly: true });
    expect(config.allowReadOnly).toBe(true);
    const params = new URLSearchParams({
      client_id: "muse-client",
      redirect_uri: "https://example.com/callback",
      state: "original-state",
      code_challenge: "original-challenge",
      scope: "accounts:read posts:read posts:write",
      resource: "https://app.simplepost.social/mcp",
      nonce: "nonce",
    });
    await config.authorize(params, mode);
    expect(fetchMock).toHaveBeenCalledWith("/api/oauth/authorize", expect.objectContaining({ method: "POST" }));
    expect(JSON.parse(fetchMock.mock.calls[0][1]!.body as string)).toEqual({
      ...Object.fromEntries(params),
      code_challenge_method: "S256",
      access_mode: mode,
    });
  },
);

it("omits the Muse form field entirely for other clients", async () => {
  const fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}"));
  const config = renderConfig({ allowReadOnly: false });
  await config.authorize(new URLSearchParams({ client_id: "chatgpt-client" }), "read_only");
  const body = JSON.parse(fetchMock.mock.calls[0][1]!.body as string);
  expect(body).not.toHaveProperty("access_mode");
});

it("rejects repeated OAuth parameters and describes role-based team access as part of ordinary consent", async () => {
  jest.mocked(auth.api.getSession).mockResolvedValueOnce({ user: { id: "team-user" } } as never);
  jest.mocked(hasFeature).mockResolvedValueOnce(true);
  const page = await OAuthAuthorizePage({ searchParams: Promise.resolve({ client_id: "muse-client" }) });
  const config = renderConfig(page.props);
  const params = new URLSearchParams({
    client_id: "muse-client",
    redirect_uri: "https://example.com/callback",
    state: "state",
    code_challenge: "challenge",
    scope: "posts:read posts:write",
  });
  for (const key of ["scope", "client_id", "redirect_uri"]) {
    const repeated = new URLSearchParams(params);
    repeated.append(key, "other");
    expect(config.validateParams(repeated)).toBe(false);
  }
  expect(config.validateParams(params)).toBe(true);
  expect(config.additionalPermissions?.(false)).toEqual([
    expect.stringContaining("Read team workspace"),
    expect.stringContaining("Manage team posts"),
  ]);
  expect(config.additionalPermissions?.(true)).toEqual([expect.stringContaining("Read team workspace")]);
  const fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}"));
  await config.authorize(params, "read_write");
  expect(JSON.parse(fetchMock.mock.calls[0][1]!.body as string)).toMatchObject({ scope: params.get("scope") });
});
