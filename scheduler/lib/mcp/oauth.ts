import crypto from "node:crypto";

import { prisma } from "@/lib/prisma";

import {
  DEFAULT_MCP_SCOPE,
  getMcpResourceUrl,
  hasMcpAuthorizationScope,
  parseMcpScopes,
  resolveMcpResource,
  validateMcpScope,
} from "./config";
import { createOidcIdToken } from "./oidc";

const TOKEN_PREFIX = "sp_mcp_";
const CODE_BYTES = 32;
const TOKEN_BYTES = 32;

/** SHA-256 hash a string and return hex. */
export function hashValue(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

/** Generate a random authorization code. */
export function generateAuthorizationCode(): string {
  return crypto.randomBytes(CODE_BYTES).toString("base64url");
}

/** Generate a random access token with prefix. */
export function generateAccessToken(): string {
  return TOKEN_PREFIX + crypto.randomBytes(TOKEN_BYTES).toString("base64url");
}

/** Generate a random client ID. */
export function generateClientId(): string {
  return "mcp_" + crypto.randomBytes(16).toString("base64url");
}

/** Generate a random client secret. */
export function generateClientSecret(): string {
  return crypto.randomBytes(32).toString("base64url");
}

/** Verify PKCE S256 challenge: base64url(sha256(verifier)) === challenge. */
export function verifyPkceS256(codeVerifier: string, codeChallenge: string): boolean {
  const computed = crypto.createHash("sha256").update(codeVerifier).digest("base64url");
  return computed === codeChallenge;
}

/** Check if a bearer token is an MCP access token. */
export function isMcpToken(token: string): boolean {
  return token.startsWith(TOKEN_PREFIX);
}

/** Store an authorization code in the database. Returns the raw code. */
export async function createAuthorizationCode(params: {
  clientId: string;
  userId: string;
  redirectUri: string;
  resource?: string;
  nonce?: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  scope?: string;
  enforceRestScopes?: boolean;
}): Promise<string> {
  const code = generateAuthorizationCode();
  const codeHash = hashValue(code);
  const resource = resolveMcpResource(params.resource);

  await prisma.mcpAuthorizationCode.create({
    data: {
      codeHash,
      clientId: params.clientId,
      userId: params.userId,
      redirectUri: params.redirectUri,
      resource,
      nonce: params.nonce,
      codeChallenge: params.codeChallenge,
      codeChallengeMethod: params.codeChallengeMethod,
      scope: params.scope ?? DEFAULT_MCP_SCOPE,
      enforceRestScopes: params.enforceRestScopes ?? false,
      expiresAt: new Date(Date.now() + 10 * 60 * 1000), // 10 minutes
    },
  });

  return code;
}

export type TokenExchangeError =
  | "code_not_found"
  | "user_not_found"
  | "client_mismatch"
  | "redirect_uri_mismatch"
  | "resource_mismatch"
  | "code_expired"
  | "pkce_failed";

export type TokenExchangeResult =
  | { ok: true; accessToken: string; expiresIn: number; idToken?: string; scope: string }
  | { ok: false; error: TokenExchangeError };

/** Exchange an authorization code for an access token. */
export async function exchangeCodeForToken(params: {
  code: string;
  clientId: string;
  redirectUri: string;
  resource?: string;
  codeVerifier: string;
}): Promise<TokenExchangeResult> {
  const codeHash = hashValue(params.code);
  const resource = resolveMcpResource(params.resource);

  const authCode = await prisma.mcpAuthorizationCode.findUnique({
    where: { codeHash },
  });

  if (!authCode) return { ok: false, error: "code_not_found" };

  // Delete the code immediately (single-use)
  await prisma.mcpAuthorizationCode.delete({ where: { id: authCode.id } });

  // Validate
  if (authCode.clientId !== params.clientId) return { ok: false, error: "client_mismatch" };
  if (authCode.redirectUri !== params.redirectUri) return { ok: false, error: "redirect_uri_mismatch" };
  if ((authCode.resource ?? getMcpResourceUrl()) !== resource) return { ok: false, error: "resource_mismatch" };
  if (authCode.expiresAt < new Date()) return { ok: false, error: "code_expired" };

  // Verify PKCE
  if (!verifyPkceS256(params.codeVerifier, authCode.codeChallenge)) return { ok: false, error: "pkce_failed" };

  // Issue access token
  const accessToken = generateAccessToken();
  const tokenHash = hashValue(accessToken);
  const expiresIn = 90 * 24 * 60 * 60; // 90 days in seconds
  const grant = validateMcpScope(authCode.scope);
  if (!grant.ok) return { ok: false, error: "code_expired" };
  const { scope } = grant;
  const includesOpenId = hasMcpAuthorizationScope(scope, "openid");
  const user = includesOpenId ? await prisma.user.findUnique({ where: { id: authCode.userId } }) : null;
  if (includesOpenId && !user) return { ok: false, error: "user_not_found" };

  await prisma.mcpAccessToken.create({
    data: {
      tokenHash,
      clientId: authCode.clientId,
      userId: authCode.userId,
      scope,
      enforceRestScopes: authCode.enforceRestScopes,
      resource,
      expiresAt: new Date(Date.now() + expiresIn * 1000),
    },
  });

  let idToken: string | undefined;
  if (user) {
    idToken = createOidcIdToken({
      clientId: authCode.clientId,
      includeEmail: hasMcpAuthorizationScope(scope, "email"),
      identity: {
        email: user.email,
        emailVerified: user.emailVerified,
        name: user.name,
        userId: user.id,
      },
      nonce: authCode.nonce,
    });
  }

  return { ok: true, accessToken, expiresIn, idToken, scope };
}

/** Authenticate an MCP access token. Returns user info or null. */
export async function authenticateMcpToken(token: string, resource = getMcpResourceUrl()) {
  if (!isMcpToken(token)) return null;

  const tokenHash = hashValue(token);

  const mcpToken = await prisma.mcpAccessToken.findUnique({
    where: { tokenHash },
    include: { user: true },
  });

  if (!mcpToken) return null;
  if (mcpToken.expiresAt < new Date()) return null;
  if (mcpToken.revokedAt) return null;
  if (mcpToken.resource && mcpToken.resource !== resource) return null;

  // Update lastUsedAt (fire-and-forget)
  prisma.mcpAccessToken
    .update({
      where: { id: mcpToken.id },
      data: { lastUsedAt: new Date() },
    })
    .catch(() => {});

  return {
    user: {
      id: mcpToken.user.id,
      name: mcpToken.user.name,
      email: mcpToken.user.email,
      emailVerified: mcpToken.user.emailVerified,
      uiLocale: mcpToken.user.uiLocale,
      image: mcpToken.user.image,
    },
    session: {
      id: mcpToken.id,
      token: "mcp",
      clientId: mcpToken.clientId,
      scope: mcpToken.scope ?? DEFAULT_MCP_SCOPE,
      enforceRestScopes: mcpToken.enforceRestScopes,
      scopes: parseMcpScopes(mcpToken.scope),
      resource: mcpToken.resource ?? getMcpResourceUrl(),
      expiresAt: mcpToken.expiresAt,
    },
  };
}

/** Register a new OAuth client (Dynamic Client Registration). */
export async function registerClient(params: {
  name: string;
  redirectUris: string[];
  scope?: string;
  tokenEndpointAuthMethod?: "client_secret_post" | "none";
}): Promise<{ clientId: string; clientSecret?: string; tokenEndpointAuthMethod: "client_secret_post" | "none" }> {
  const clientId = generateClientId();
  const tokenEndpointAuthMethod = params.tokenEndpointAuthMethod ?? "client_secret_post";
  const clientSecret = tokenEndpointAuthMethod === "client_secret_post" ? generateClientSecret() : undefined;
  const clientSecretHash = clientSecret ? hashValue(clientSecret) : undefined;

  await prisma.mcpOAuthClient.create({
    data: {
      clientId,
      clientSecret: clientSecretHash ?? null,
      name: params.name,
      redirectUris: params.redirectUris,
      scope: params.scope ?? DEFAULT_MCP_SCOPE,
    },
  });

  return { clientId, clientSecret, tokenEndpointAuthMethod };
}

/** Validate a client exists and the redirect URI is allowed. */
export async function validateClient(clientId: string, redirectUri?: string) {
  const client = await prisma.mcpOAuthClient.findUnique({
    where: { clientId },
  });

  if (!client) return null;

  if (redirectUri && !client.redirectUris.includes(redirectUri)) {
    return null;
  }

  return client;
}

/** Update a dynamic OAuth client's registered scope after a compatible app scope upgrade. */
export async function updateClientScope(clientId: string, scope: string): Promise<void> {
  await prisma.mcpOAuthClient.update({
    where: { clientId },
    data: { scope },
  });
}

/** Clean up expired authorization codes and tokens. */
export async function cleanupExpired(): Promise<void> {
  const now = new Date();
  await Promise.all([
    prisma.mcpAuthorizationCode.deleteMany({ where: { expiresAt: { lt: now } } }),
    prisma.mcpAccessToken.deleteMany({ where: { expiresAt: { lt: now } } }),
  ]);
}

/** Revoke an MCP bearer token. RFC 7009 treats unknown tokens as success. */
export async function revokeMcpToken(token: string): Promise<void> {
  if (!isMcpToken(token)) return;

  await prisma.mcpAccessToken.updateMany({
    where: { tokenHash: hashValue(token), revokedAt: null },
    data: { revokedAt: new Date() },
  });
}
