import crypto from "node:crypto";

import { NextRequest, NextResponse } from "next/server";

import { GET as start } from "@/app/api/connect/[platform]/route";
import { GET as callback } from "@/app/api/connect/callback/[platform]/route";
import { handlePlatformCallback } from "@/lib/oauth";
import { BLUESKY_CLIENT_ASSERTION_TYPE } from "@/lib/oauth/bluesky-client";
import { verifyOAuthState } from "@/lib/oauth/state";

jest.mock("@/lib/middleware/auth", () => ({ requireAuth: async () => ({ user: { id: "user-1" } }) }));
jest.mock("@/lib/features", () => ({ getUserFeatures: async () => [], hasFeature: async () => false }));
jest.mock("@/lib/analytics/events", () => ({ recordFunnelEvent: jest.fn(), measurementFailure: () => "test_error" }));
jest.mock("@/lib/workspaces/connections", () => ({ workspaceConnections: async () => ({ workspaceId: null }) }));
jest.mock("@/lib/oauth", () => ({
  ...jest.requireActual("@/lib/oauth/state"),
  ...jest.requireActual("@/lib/oauth/errors"),
  ...jest.requireActual("@/lib/oauth/pkce"),
  getPlatformOAuthConfig: () => ({
    authUrl: "https://bsky.social/oauth/authorize",
    tokenUrl: "https://bsky.social/oauth/token",
    clientId: "https://test.simplepost.social/oauth/client-metadata.json",
    scope: "atproto transition:generic",
    responseType: "code",
    requiresPkce: true,
  }),
  handlePlatformCallback: jest.fn(),
}));

const originalEnv = process.env;
const appUrl = "https://test.simplepost.social";
const issuer = "https://bsky.social";
const redirectUri = `${appUrl}/api/connect/callback/bluesky`;
const params = { params: Promise.resolve({ platform: "bluesky" }) };
const connectRequest = () => new NextRequest(`${appUrl}/api/connect/bluesky`);
const providerResponse = (body: object, status: number, nonce: string) =>
  Response.json(body, { status, headers: { "DPoP-Nonce": nonce } });
const decode = (segment: string) => JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));

beforeEach(() => {
  jest.clearAllMocks();
  const { privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  process.env = {
    ...originalEnv,
    NEXT_PUBLIC_APP_URL: `${appUrl}/`,
    BLUESKY_CLIENT_ID: `${appUrl}/oauth/client-metadata.json`,
    BLUESKY_OAUTH_ISSUER: issuer,
    BLUESKY_CLIENT_PRIVATE_JWK: JSON.stringify(privateKey.export({ format: "jwk" })),
  };
  jest.mocked(handlePlatformCallback).mockResolvedValue(NextResponse.redirect(`${appUrl}/accounts?success=true`));
});
afterEach(() => {
  jest.restoreAllMocks();
  process.env = originalEnv;
});

function inspectRequest(call: [string | URL | Request, RequestInit?]) {
  const [url, init] = call;
  const [headerPart, payloadPart, signature] = new Headers(init?.headers).get("DPoP")!.split(".");
  const header = decode(headerPart);
  const proof = decode(payloadPart);
  const key = crypto.createPublicKey({ format: "jwk", key: header.jwk });
  expect(
    crypto.verify(
      "sha256",
      Buffer.from(`${headerPart}.${payloadPart}`),
      { key, dsaEncoding: "ieee-p1363" },
      Buffer.from(signature, "base64url"),
    ),
  ).toBe(true);
  expect(proof).toMatchObject({ htu: url, htm: "POST" });
  const body = Object.fromEntries(init?.body as URLSearchParams);
  expect(body.client_assertion_type).toBe(BLUESKY_CLIENT_ASSERTION_TYPE);
  return { body, proof, jwk: header.jwk };
}

function getCallbackRequest(state: string, cookie: { name: string; value: string }, callbackIssuer = issuer) {
  const url = new URL(redirectUri);
  url.search = new URLSearchParams({ code: "provider-code", state, iss: callbackIssuer }).toString();
  return new NextRequest(url, { headers: { cookie: `${cookie.name}=${encodeURIComponent(cookie.value)}` } });
}

it("registers the authorization before redirecting and exchanges the code with the same DPoP key", async () => {
  const fetchMock = jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(providerResponse({ error: "use_dpop_nonce" }, 400, "par-challenge"))
    .mockResolvedValueOnce(providerResponse({ request_uri: "urn:example:request" }, 201, "par-nonce"))
    .mockResolvedValueOnce(providerResponse({ error: "use_dpop_nonce" }, 400, "token-challenge"))
    .mockResolvedValueOnce(providerResponse({ access_token: "test-token", sub: "did:plc:test" }, 200, "token-nonce"));

  const started = await start(connectRequest(), params);
  const destination = new URL(started.headers.get("location")!);
  expect(destination.origin + destination.pathname).toBe(`${issuer}/oauth/authorize`);
  expect(Object.fromEntries(destination.searchParams)).toEqual({
    client_id: `${appUrl}/oauth/client-metadata.json`,
    request_uri: "urn:example:request",
  });

  const first = inspectRequest(fetchMock.mock.calls[0]);
  const pushed = inspectRequest(fetchMock.mock.calls[1]);
  expect(pushed.body).toMatchObject({
    redirect_uri: redirectUri,
    scope: "atproto transition:generic",
    response_type: "code",
    code_challenge_method: "S256",
  });
  expect(verifyOAuthState(pushed.body.state)).toMatchObject({ userId: "user-1", platform: "bluesky" });
  expect(pushed.proof).toMatchObject({ htu: `${issuer}/oauth/par`, nonce: "par-challenge" });
  expect(pushed.proof.jti).not.toBe(first.proof.jti);
  expect(pushed.body.client_assertion).not.toBe(first.body.client_assertion);

  const cookie = started.cookies.get("oauth_pkce_bluesky")!;
  expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: "lax", maxAge: 600 });
  const result = await callback(getCallbackRequest(pushed.body.state, cookie), params);

  expect(result.headers.get("location")).toContain("success=true");
  const firstToken = inspectRequest(fetchMock.mock.calls[2]);
  const tokenRetry = inspectRequest(fetchMock.mock.calls[3]);
  expect(firstToken.proof.nonce).toBe("par-nonce");
  expect(tokenRetry.proof).toMatchObject({ htu: `${issuer}/oauth/token`, nonce: "token-challenge" });
  expect(tokenRetry.jwk).toEqual(pushed.jwk);
  expect(tokenRetry.body).toMatchObject({
    code: "provider-code",
    grant_type: "authorization_code",
    redirect_uri: redirectUri,
  });
  expect(crypto.createHash("sha256").update(tokenRetry.body.code_verifier).digest("base64url")).toBe(
    pushed.body.code_challenge,
  );
  expect(handlePlatformCallback).toHaveBeenCalledWith(
    expect.objectContaining({
      accessToken: "test-token",
      tokenMetadata: expect.objectContaining({ dpopPublicJwk: pushed.jwk, tokenDpopNonce: "token-nonce" }),
    }),
  );
});

it("rejects a callback from another issuer before exchanging the code", async () => {
  const fetchMock = jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(providerResponse({ request_uri: "urn:example:request" }, 201, "par-nonce"));
  const started = await start(connectRequest(), params);
  const { body } = inspectRequest(fetchMock.mock.calls[0]);
  const cookie = started.cookies.get("oauth_pkce_bluesky")!;
  const result = await callback(getCallbackRequest(body.state, cookie, "https://wrong.example"), params);

  expect(new URL(result.headers.get("location")!).searchParams.has("error")).toBe(true);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(handlePlatformCallback).not.toHaveBeenCalled();
});

it("returns to Accounts when Bluesky rejects the authorization without retrying unrelated errors", async () => {
  const fetchMock = jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(providerResponse({ error: "invalid_request" }, 400, "nonce"));
  const result = await start(connectRequest(), params);
  const destination = new URL(result.headers.get("location")!);

  expect(destination.origin + destination.pathname).toBe(`${appUrl}/accounts`);
  expect(destination.searchParams.has("error")).toBe(true);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(result.cookies.get("oauth_pkce_bluesky")).toBeUndefined();
});
