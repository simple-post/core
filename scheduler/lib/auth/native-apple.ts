import { hostedConfig } from "../../hosted-config/runtime";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { handleOAuthUserInfo } from "better-auth/oauth2";
import { createRemoteJWKSet, importPKCS8, jwtVerify, SignJWT } from "jose";
import { z } from "zod";

import { prisma } from "../prisma";
import { getEncryptionProvider } from "../security/encryption";

const issuer = "https://appleid.apple.com";
const keys = createRemoteJWKSet(new URL("/auth/keys", issuer));
export const nativeAppleSignInPath = "/sign-in/apple-native";

function credentials() {
  const teamId = hostedConfig.APPLE_SIGN_IN_TEAM_ID;
  const keyId = hostedConfig.APPLE_SIGN_IN_KEY_ID;
  const privateKey = hostedConfig.APPLE_SIGN_IN_PRIVATE_KEY;
  if (!teamId || !keyId || !privateKey) return null;

  return {
    teamId,
    keyId,
    privateKey: privateKey.replaceAll(String.raw`\n`, "\n"),
    bundleId: process.env.APPLE_SIGN_IN_BUNDLE_ID || "com.creafexlab.simplepost",
  };
}

export function nativeAppleSignInEnabled() {
  return credentials() !== null;
}

const input = z.object({
  identityToken: z.string().min(1).max(8192),
  authorizationCode: z.string().min(1).max(1024),
  nonce: z.uuid(),
  firstName: z.string().trim().max(100).optional(),
  lastName: z.string().trim().max(100).optional(),
});

const appleTokens = z.object({
  id_token: z.string().min(1),
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().positive(),
});

async function validateIdentity(token: string, bundleId: string) {
  const { payload } = await jwtVerify<{ nonce?: string; email?: string; email_verified?: boolean | string }>(
    token,
    keys,
    {
      issuer,
      audience: bundleId,
      algorithms: ["RS256"],
      maxTokenAge: "5m",
      requiredClaims: ["sub", "exp", "iat"],
    },
  );
  if (!payload.sub) throw new Error("Missing Apple subject");
  return { ...payload, sub: payload.sub };
}

async function clientSecret(configuration: NonNullable<ReturnType<typeof credentials>>) {
  return new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: configuration.keyId })
    .setIssuer(configuration.teamId)
    .setSubject(configuration.bundleId)
    .setAudience(issuer)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(await importPKCS8(configuration.privateKey, "ES256"));
}

async function exchangeCode(code: string, configuration: NonNullable<ReturnType<typeof credentials>>) {
  const response = await fetch(new URL("/auth/token", issuer), {
    method: "POST",
    body: new URLSearchParams({
      client_id: configuration.bundleId,
      client_secret: await clientSecret(configuration),
      code,
      grant_type: "authorization_code",
    }),
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error("Apple did not accept the authorization code");
  return appleTokens.parse(await response.json());
}

export async function revokeAppleTokens(accounts: { refreshToken: string | null; accessToken: string | null }[]) {
  if (accounts.length === 0) return;
  const configuration = credentials();
  if (!configuration) throw new Error("Apple token revocation is unavailable");
  const secret = await clientSecret(configuration);
  const encryption = getEncryptionProvider();
  for (const account of accounts) {
    const stored = account.refreshToken ?? account.accessToken;
    if (!stored) throw new Error("Apple token is missing");
    const response = await fetch(new URL("/auth/revoke", issuer), {
      method: "POST",
      body: new URLSearchParams({
        client_id: configuration.bundleId,
        client_secret: secret,
        token: encryption.decrypt(stored),
        token_type_hint: account.refreshToken ? "refresh_token" : "access_token",
      }),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error("Apple token revocation failed");
  }
}

export function nativeAppleSignIn() {
  return {
    id: "native-apple-sign-in",
    endpoints: {
      signInAppleNative: createAuthEndpoint(nativeAppleSignInPath, { method: "POST", body: input }, async (ctx) => {
        const configuration = credentials();
        if (!configuration) throw new APIError("NOT_FOUND", { message: "Apple sign-in is unavailable." });

        let identity;
        let validated;
        let signedAccount;
        try {
          identity = await validateIdentity(ctx.body.identityToken, configuration.bundleId);
          if (identity.nonce !== ctx.body.nonce) throw new Error("Apple nonce mismatch");
          validated = await exchangeCode(ctx.body.authorizationCode, configuration);
          signedAccount = await validateIdentity(validated.id_token, configuration.bundleId);
          if (identity.sub !== signedAccount.sub || (signedAccount.nonce && signedAccount.nonce !== identity.nonce)) {
            throw new Error("Apple authorization code does not match the identity token");
          }
        } catch {
          throw new APIError("UNAUTHORIZED", { message: "Apple sign-in could not be verified. Please try again." });
        }

        const linked = await prisma.account.findFirst({
          where: { providerId: "apple", accountId: signedAccount.sub },
          select: { refreshToken: true, user: { select: { email: true, emailVerified: true } } },
        });
        const [verifiedEmail] = [identity, signedAccount].flatMap(({ email, email_verified }) =>
          typeof email === "string" && (email_verified === true || email_verified === "true") ? [email] : [],
        );
        const email = linked?.user.email ?? verifiedEmail;
        if (!email || (!validated.refresh_token && !linked?.refreshToken)) {
          throw new APIError("UNAUTHORIZED", { message: "Apple did not provide the information needed to sign in." });
        }

        const encryption = getEncryptionProvider();
        const name = [ctx.body.firstName, ctx.body.lastName].filter(Boolean).join(" ");
        const session = await handleOAuthUserInfo(ctx, {
          userInfo: {
            id: signedAccount.sub,
            email,
            emailVerified: linked?.user.emailVerified ?? true,
            name,
          },
          account: {
            providerId: "apple",
            accountId: signedAccount.sub,
            idToken: encryption.encrypt(validated.id_token),
            accessToken: encryption.encrypt(validated.access_token),
            refreshToken: validated.refresh_token ? encryption.encrypt(validated.refresh_token) : undefined,
            accessTokenExpiresAt: new Date(Date.now() + validated.expires_in * 1000),
          },
        });
        if (!session.data) {
          throw new APIError("UNAUTHORIZED", { message: "Apple sign-in could not be completed for this account." });
        }
        await setSessionCookie(ctx, session.data);
        return ctx.json({ signedIn: true });
      }),
    },
  };
}
