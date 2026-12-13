import crypto from "node:crypto";

import { z } from "zod";

import { authLogger } from "@/lib/logger";
import { addBlueskyClientAuthentication, getBlueskyClientId, getBlueskyOAuthIssuer } from "@/lib/oauth/bluesky-client";
import { OAuthCallbackError } from "@/lib/oauth/errors";
import type { OAuthTokenResponse } from "@/lib/oauth/types";

const authorizationSession = z.object({
  state: z.string().min(1),
  codeVerifier: z.string().min(1),
  dpopKey: z.string().min(1),
  nonce: z.string().min(1),
});
type BlueskyAuthorizationSession = z.infer<typeof authorizationSession>;

export function readBlueskyAuthorization(value: string, state: string): BlueskyAuthorizationSession | null {
  try {
    const session = authorizationSession.parse(JSON.parse(value));
    return session.state === state ? session : null;
  } catch {
    return null;
  }
}

function createDpopProof(url: string, privateKey: crypto.KeyObject, nonce?: string): string {
  const header = { typ: "dpop+jwt", alg: "ES256", jwk: crypto.createPublicKey(privateKey).export({ format: "jwk" }) };
  const payload = {
    htu: url,
    htm: "POST",
    jti: crypto.randomUUID(),
    iat: Math.floor(Date.now() / 1000),
    ...(nonce && { nonce }),
  };
  const encoded = [header, payload].map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".");
  const signature = crypto.sign("sha256", Buffer.from(encoded), { key: privateKey, dsaEncoding: "ieee-p1363" });
  return `${encoded}.${signature.toString("base64url")}`;
}

async function postBlueskyOAuth(
  url: string,
  params: URLSearchParams,
  privateKey: crypto.KeyObject,
  nonce?: string,
): Promise<{ response: Response; nonce: string }> {
  const send = (requestNonce?: string) => {
    const body = new URLSearchParams(params);
    addBlueskyClientAuthentication(body);
    return fetch(url, {
      method: "POST",
      body,
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        DPoP: createDpopProof(url, privateKey, requestNonce),
      },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
  };

  let response = await send(nonce);
  const challenge = response.headers.get("DPoP-Nonce");
  if (challenge && challenge !== nonce && (response.status === 400 || response.status === 401)) {
    const error = (await response.json().catch(() => null)) as { error?: string } | null;
    if (error?.error === "use_dpop_nonce") response = await send(challenge);
  }

  const nextNonce = response.headers.get("DPoP-Nonce");
  if (!response.ok || !nextNonce) {
    authLogger.warn(
      { platform: "bluesky", status: response.status, path: new URL(url).pathname },
      "Bluesky OAuth request failed",
    );
    throw new OAuthCallbackError("token_exchange_failed", "Bluesky rejected the OAuth request");
  }
  return { response, nonce: nextNonce };
}

export async function pushBlueskyAuthorization(authUrl: URL, state: string, codeVerifier: string) {
  const { privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const { response, nonce } = await postBlueskyOAuth(
    `${getBlueskyOAuthIssuer()}/oauth/par`,
    authUrl.searchParams,
    privateKey,
  );
  const { request_uri: requestUri } = (await response.json()) as { request_uri?: unknown };
  if (typeof requestUri !== "string" || !requestUri.trim()) {
    throw new Error("Bluesky did not return an authorization request URI");
  }

  const destination = new URL(authUrl);
  destination.search = new URLSearchParams({ client_id: getBlueskyClientId(), request_uri: requestUri }).toString();
  const session: BlueskyAuthorizationSession = {
    state,
    codeVerifier,
    dpopKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64url"),
    nonce,
  };
  return { destination, session: JSON.stringify(session) };
}

export async function exchangeCodeForBlueskyToken(
  tokenUrl: string,
  code: string,
  redirectUri: string,
  session: BlueskyAuthorizationSession,
) {
  const privateKey = crypto.createPrivateKey({
    key: Buffer.from(session.dpopKey, "base64url"),
    format: "der",
    type: "pkcs8",
  });
  const params = new URLSearchParams({
    client_id: getBlueskyClientId(),
    code,
    redirect_uri: redirectUri,
    grant_type: "authorization_code",
    code_verifier: session.codeVerifier,
  });
  const { response, nonce } = await postBlueskyOAuth(tokenUrl, params, privateKey, session.nonce);
  return {
    tokenData: (await response.json()) as OAuthTokenResponse,
    tokenMetadata: {
      dpopPublicJwk: crypto.createPublicKey(privateKey).export({ format: "jwk" }),
      dpopPrivateJwk: privateKey.export({ format: "jwk" }),
      tokenDpopNonce: nonce,
    },
  };
}
