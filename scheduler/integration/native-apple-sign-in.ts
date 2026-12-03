import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";

import { exportJWK, exportPKCS8, generateKeyPair, jwtVerify, SignJWT } from "jose";

import { auth } from "../lib/auth/auth";
import { nativeAppleSignInEnabled } from "../lib/auth/native-apple";
import { prisma } from "../lib/prisma";
import { getEncryptionProvider, isEncryptedValue } from "../lib/security/encryption";

async function main() {
  const database = new URL(process.env.DATABASE_URL || "");
  const origin = "http://localhost:3000";
  assert.ok(
    ["localhost", "127.0.0.1"].includes(database.hostname) && database.pathname === "/simplepost_review",
    "Disposable local review database required",
  );
  const [identity] = await prisma.$queryRaw<{ current_database: string; current_user: string }[]>`
    SELECT current_database(), current_user
  `;
  assert.equal(identity.current_database, "simplepost_review");
  assert.equal(identity.current_user, "postgres");
  process.env.SCHEDULER_ENCRYPTION_KEY = randomBytes(32).toString("hex");

  const issuer = "https://appleid.apple.com";
  const bundle = "com.creafexlab.simplepost.integration";
  const keyId = "TEST_CLIENT_KEY";
  const teamId = "TEST_APPLE_TEAM";
  const subject = randomUUID();
  const email = `apple-${subject}@example.invalid`;
  const apple = await generateKeyPair("RS256");
  const client = await generateKeyPair("ES256", { extractable: true });
  const jwk = { ...(await exportJWK(apple.publicKey)), alg: "RS256", kid: "test-apple-key" };

  const originalFetch = globalThis.fetch;
  const authorizations = new Map<string, string>();
  const post = (body: { identityToken: string; authorizationCode: string; nonce: string; firstName?: string }) =>
    auth.handler(
      new Request(`${origin}/api/auth/sign-in/apple-native`, {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify(body),
      }),
    );
  async function grant(knownEmail: boolean, account = subject, audience = bundle) {
    const nonce = randomUUID();
    const authorizationCode = randomUUID();
    const identityToken = await new SignJWT({
      nonce,
      ...(knownEmail ? { email, email_verified: "true" } : {}),
    })
      .setProtectedHeader({ alg: "RS256", kid: jwk.kid })
      .setIssuer(issuer)
      .setAudience(audience)
      .setSubject(account)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(apple.privateKey);
    authorizations.set(authorizationCode, identityToken);
    return { identityToken, authorizationCode, nonce };
  }
  async function lookupSession(response: Response) {
    assert.equal(response.status, 200);
    const cookie = response.headers
      .getSetCookie()
      .map((entry) => entry.split(";")[0])
      .join("; ");
    const session = await auth.handler(new Request(`${origin}/api/auth/get-session`, { headers: { cookie } }));
    const body = await session.json();
    return body.user;
  }
  async function expectRejected(body: Awaited<ReturnType<typeof grant>>, status = 401) {
    const response = await post(body);
    assert.equal(response.status, status);
  }

  globalThis.fetch = async (target, options) => {
    const url = target instanceof Request ? target.url : String(target);
    if (url === `${issuer}/auth/keys`) return Response.json({ keys: [jwk] });
    assert.equal(url, `${issuer}/auth/token`);
    const body = new URLSearchParams(String(options?.body));
    assert.equal(body.get("client_id"), bundle);
    assert.equal(body.get("grant_type"), "authorization_code");
    const signedSecret = await jwtVerify(body.get("client_secret")!, client.publicKey, {
      algorithms: ["ES256"],
      issuer: teamId,
      audience: issuer,
      subject: bundle,
    });
    assert.equal(signedSecret.protectedHeader.kid, keyId);
    const code = body.get("code")!;
    const token = authorizations.get(code);
    authorizations.delete(code);
    if (!token) return Response.json({ error: "invalid_grant" }, { status: 400 });
    return Response.json({
      id_token: token,
      refresh_token: "fixture-refresh",
      access_token: "fixture-access",
      expires_in: 3600,
    });
  };

  try {
    assert.equal(nativeAppleSignInEnabled(), false);
    await expectRejected(await grant(true), 404);
    process.env.APPLE_SIGN_IN_TEAM_ID = teamId;
    process.env.APPLE_SIGN_IN_KEY_ID = keyId;
    process.env.APPLE_SIGN_IN_BUNDLE_ID = bundle;
    process.env.APPLE_SIGN_IN_PRIVATE_KEY = await exportPKCS8(client.privateKey);
    assert.equal(nativeAppleSignInEnabled(), true);

    await expectRejected(await grant(true, subject, "com.example.wrong"));
    const first = await grant(true);
    await expectRejected({ ...first, nonce: randomUUID() });
    const other = await grant(true, randomUUID());
    await expectRejected({ ...first, authorizationCode: other.authorizationCode });
    const sameSubject = await grant(true);
    await expectRejected({ ...first, authorizationCode: sameSubject.authorizationCode });
    assert.equal(await prisma.user.count({ where: { email } }), 0);

    const user = await lookupSession(await post({ ...first, firstName: "Apple reviewer fixture" }));
    assert.equal(user.email, email);
    assert.equal(user.name, "Apple reviewer fixture");
    await expectRejected(first);
    const account = await prisma.account.findFirstOrThrow({
      where: { providerId: "apple", userId: user.id },
    });
    assert.equal(account.accountId, subject);
    for (const token of [account.idToken, account.accessToken, account.refreshToken]) {
      assert.equal(typeof token, "string");
      assert.ok(isEncryptedValue(token!));
    }
    assert.equal(getEncryptionProvider().decrypt(account.refreshToken!), "fixture-refresh");

    const returning = await lookupSession(await post(await grant(false)));
    assert.equal(returning.id, user.id, "Returning authorizations may omit the email claim");
    assert.equal(returning.name, user.name);
    assert.equal(await prisma.account.count({ where: { providerId: "apple", userId: user.id } }), 1);
    process.stdout.write(
      "PASS Apple audience, nonce, code binding, replay rejection, encrypted tokens and returning sessions\n",
    );
  } finally {
    globalThis.fetch = originalFetch;
    await prisma.user.deleteMany({ where: { email } });
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
