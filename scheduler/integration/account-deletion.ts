/* eslint-disable unicorn/no-await-expression-member -- Integration assertions inspect committed database values. */
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";

import { NextRequest } from "next/server";

import { exportPKCS8, generateKeyPair, jwtVerify } from "jose";

import { DELETE, GET, POST } from "../app/api/v1/account-deletion/route";
import { hostedPublic } from "../hosted-config/public";
import { processAccountDeletion } from "../lib/auth/account-deletion";
import { auth } from "../lib/auth/auth";
import { prisma } from "../lib/prisma";
import { getEncryptionProvider } from "../lib/security/encryption";

async function main() {
  const database = new URL(process.env.DATABASE_URL || "");
  assert.ok(["localhost", "127.0.0.1"].includes(database.hostname) && database.pathname === "/simplepost_review");
  const [identity] = await prisma.$queryRaw<{ current_database: string; current_user: string }[]>`
    SELECT current_database(), current_user
  `;
  assert.equal(identity.current_database, "simplepost_review");
  assert.equal(identity.current_user, "postgres");
  assert.ok(!process.env.S3_STORAGE_BUCKET, "External storage must be disabled in this fixture");

  const origin = "http://localhost:3000";
  // The fixture runs in its own Node process with the local auth server.
  hostedPublic.NEXT_PUBLIC_APP_URL = origin;
  const email = `deletion-${randomUUID()}@example.invalid`;
  const otherId = randomUUID();
  const otherEmail = `${otherId}@example.invalid`;
  const appleKey = await generateKeyPair("ES256", { extractable: true });
  process.env.APPLE_SIGN_IN_TEAM_ID = "TEST_APPLE_TEAM";
  process.env.APPLE_SIGN_IN_KEY_ID = "TEST_CLIENT_KEY";
  process.env.APPLE_SIGN_IN_PRIVATE_KEY = await exportPKCS8(appleKey.privateKey);
  process.env.SCHEDULER_ENCRYPTION_KEY = randomBytes(32).toString("hex");
  process.env.S3_STORAGE_BASE_URL = "http://127.0.0.1:43818/media";

  const originalFetch = globalThis.fetch;
  let code = "";
  let failConfirmation = true;
  let notifications = 0;
  let revocations = 0;
  globalThis.fetch = async (target, options) => {
    if (String(target) === "https://appleid.apple.com/auth/revoke") {
      const body = new URLSearchParams(String(options?.body));
      assert.equal(body.get("client_id"), "com.creafexlab.simplepost");
      assert.equal(body.get("token_type_hint"), "refresh_token");
      assert.equal(body.get("token"), "fixture-refresh");
      await jwtVerify(body.get("client_secret")!, appleKey.publicKey, {
        issuer: "TEST_APPLE_TEAM",
        audience: "https://appleid.apple.com",
        subject: "com.creafexlab.simplepost",
      });
      revocations++;
      return new Response(null, { status: 200 });
    }
    assert.equal(String(target), "https://api.resend.com/emails");
    const message = JSON.parse(String(options?.body));
    assert.equal(Array.isArray(message.to) ? message.to[0] : message.to, email);
    if (message.subject === "Your SimplePost account was deleted") {
      notifications++;
      return failConfirmation
        ? Response.json({ name: "validation_error", message: "Fixture failure" }, { status: 422 })
        : Response.json({ id: "local-completion" });
    }
    code = message.subject.match(/^\d{6}/)[0];
    return Response.json({ id: "local-code" });
  };

  let cookie = "";
  let userId = "";
  let deletionId = "";
  const request = (method: string, body?: unknown, requestOrigin = origin) =>
    new NextRequest(`${origin}/api/v1/account-deletion`, {
      method,
      headers: { origin: requestOrigin, cookie, "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const authRequest = (path: string, body: unknown) =>
    auth.handler(
      new Request(`${origin}/api/auth/${path}`, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );

  try {
    assert.equal((await GET(request("GET"))).status, 401);
    assert.equal((await authRequest("email-otp/send-verification-otp", { email, type: "sign-in" })).status, 200);
    const login = await authRequest("sign-in/email-otp", { email, otp: code });
    assert.equal(login.status, 200);
    cookie = login.headers
      .getSetCookie()
      .map((entry) => entry.split(";")[0])
      .join("; ");
    userId = (await prisma.user.findUniqueOrThrow({ where: { email } })).id;
    await prisma.user.create({ data: { id: otherId, name: "Other fixture", email: otherEmail } });
    assert.equal((await POST(request("POST", { confirmed: true }, "https://example.invalid"))).status, 403);
    assert.equal((await POST(request("POST", {}))).status, 400);
    assert.equal((await GET(request("GET"))).status, 200);
    const submissions = await Promise.all([
      POST(request("POST", { confirmed: true })),
      POST(request("POST", { confirmed: true, userId: otherId })),
    ]);
    assert.ok(submissions.every((response) => response.ok));
    assert.equal(await prisma.accountDeletionRequest.count({ where: { userId } }), 1);
    assert.equal(await prisma.accountDeletionRequest.count({ where: { userId: otherId } }), 0);
    assert.equal((await DELETE(request("DELETE"))).status, 200);
    assert.equal(await prisma.accountDeletionRequest.count({ where: { userId } }), 0);
    assert.equal((await POST(request("POST", { confirmed: true }))).status, 200);
    deletionId = (await prisma.accountDeletionRequest.findUniqueOrThrow({ where: { userId } })).id;

    const uploadKey = `uploads/${userId}/draft.jpg`;
    await prisma.post.create({
      data: {
        userId,
        status: "draft",
        message: "Disposable draft",
        media: {
          create: [
            {
              url: `${process.env.S3_STORAGE_BASE_URL}/${uploadKey}`,
              type: "image",
              filename: "draft.jpg",
              size: 12,
            },
          ],
        },
      },
    });
    await prisma.account.create({
      data: {
        id: randomUUID(),
        providerId: "apple",
        accountId: randomUUID(),
        userId,
        refreshToken: getEncryptionProvider().encrypt("fixture-refresh"),
      },
    });
    const team = await prisma.teamWorkspace.create({
      data: { creatorId: userId, name: "Disposable workspace", icon: "D", description: "" },
    });
    const shared = await prisma.teamWorkspace.create({
      data: {
        creatorId: otherId,
        name: "Shared workspace",
        icon: "S",
        description: "",
        members: { create: { userId, role: "Editor", approver: false } },
        states: { create: { name: "In progress", kind: "progress", position: 0 } },
      },
      include: { states: true },
    });
    const sharedPost = await prisma.teamPost.create({
      data: {
        workspaceId: shared.id,
        stateId: shared.states[0].id,
        ownerId: userId,
        title: "A shared draft",
        plannedAt: new Date(),
        variants: [],
        events: {
          create: { actorId: userId, actorName: "Deleting user", kind: "comment", body: "Personal review note" },
        },
      },
    });
    const active = await prisma.post.create({ data: { userId, message: "Current dispatch", status: "pending" } });
    await assert.rejects(processAccountDeletion(deletionId), /Publishing is still in progress/);
    assert.equal(revocations, 0);
    await prisma.post.delete({ where: { id: active.id } });
    await DELETE(request("DELETE"));
    assert.equal(await prisma.accountDeletionRequest.count({ where: { id: deletionId } }), 1);

    await assert.rejects(processAccountDeletion(deletionId));
    assert.equal(revocations, 1);
    assert.equal(await prisma.user.count({ where: { id: userId } }), 0);
    assert.equal(await prisma.user.count({ where: { id: otherId } }), 1);
    assert.equal(await prisma.teamWorkspace.count({ where: { id: team.id } }), 0);
    const remaining = await prisma.teamPost.findUniqueOrThrow({
      where: { id: sharedPost.id },
      include: { events: true },
    });
    assert.equal(remaining.ownerId, null);
    assert.equal(remaining.events[0].actorId, "deleted-account");
    assert.equal(remaining.events[0].body, "");
    assert.equal(await prisma.session.count({ where: { userId } }), 0);
    assert.equal(await prisma.storageDeletion.count({ where: { key: uploadKey, state: "queued" } }), 1);
    assert.equal(
      (await prisma.accountDeletionRequest.findUniqueOrThrow({ where: { id: deletionId } })).recipient,
      email,
    );
    failConfirmation = false;
    await processAccountDeletion(deletionId);
    await processAccountDeletion(deletionId);
    assert.equal(revocations, 1);
    assert.equal(notifications, 2);
    const completed = await prisma.accountDeletionRequest.findUniqueOrThrow({ where: { id: deletionId } });
    assert.ok(completed.completedAt);
    assert.equal(completed.recipient, null);
    assert.equal(completed.userId, null);
    assert.equal((await GET(request("GET"))).status, 401);
    process.stdout.write(
      "PASS account deletion session, origin, confirmation, idempotency, cancellation, Apple revocation, purge and email retry\n",
    );
  } finally {
    globalThis.fetch = originalFetch;
    await prisma.accountDeletionRequest.deleteMany({ where: { OR: [{ id: deletionId }, { userId }] } });
    await prisma.storageDeletion.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { email: { in: [email, otherEmail] } } });
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
