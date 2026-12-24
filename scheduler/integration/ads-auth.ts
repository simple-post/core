/** Actual Better Auth hooks with a disposable database; no external conversion requests. */
import assert from "node:assert/strict";

async function main() {
  const url = new URL(process.env.DATABASE_URL || "");
  assert.ok(["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname === "/simplepost_review");
  process.env.NEXT_PUBLIC_APP_URL = "https://app.simplepost.social";
  process.env.OPENAI_ADS_MEASUREMENT_ENABLED = "true";
  process.env.OPENAI_ADS_PIXEL_ID = "test-only-pixel";
  process.env.OPENAI_CONVERSIONS_API_KEY = "test-only-key";
  Object.assign(process.env, { NODE_ENV: "production" });
  const { auth } = await import("../lib/auth/auth");
  const { prisma } = await import("../lib/prisma");
  const { syncAdsPermission } = await import("../lib/analytics/ads-permission");
  const { ensureTrialStarted } = await import("../lib/billing/trial");
  const { openAiMilestoneEvents } = await import("../lib/analytics/openai-ads");
  const email = "ads-enrollment-review@example.invalid";
  const iosEmail = "ads-ios-review@example.invalid";
  let sentOtp = "";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    assert.equal(String(input), "https://api.resend.com/emails");
    sentOtp = JSON.parse(String(init?.body)).subject.match(/: (\d{6})$/)[1];
    return Response.json({ id: "local-review-email" });
  };
  await prisma.user.deleteMany({ where: { email: { in: [email, iosEmail] } } });
  let loginAttempt = 0;
  async function login(address = email, additionalHeaders: Record<string, string> = {}) {
    const headers = {
      "content-type": "application/json",
      origin: "https://app.simplepost.social",
      cookie: "",
      "x-forwarded-for": `198.51.100.${++loginAttempt}`,
      ...additionalHeaders,
    };
    const start = await auth.handler(
      new Request("https://app.simplepost.social/api/auth/email-otp/send-verification-otp", {
        method: "POST",
        headers,
        body: JSON.stringify({ email: address, type: "sign-in" }),
      }),
    );
    assert.equal(start.status, 200, await start.clone().text());
    const response = await auth.handler(
      new Request("https://app.simplepost.social/api/auth/sign-in/email-otp", {
        method: "POST",
        headers,
        body: JSON.stringify({ email: address, otp: sentOtp }),
      }),
    );
    assert.equal(response.status, 200, await response.clone().text());
    return response.headers
      .getSetCookie()
      .map((entry) => entry.split(";")[0])
      .join("; ");
  }
  try {
    const cookie = await login();
    const user = await prisma.user.findUniqueOrThrow({ where: { email }, include: { openAiAdsMeasurement: true } });
    assert.equal(user.openAiAdsMeasurement?.enrollmentMode, "automatic");
    assert.equal(user.openAiAdsMeasurement.permissionGrantedAt, null);
    assert.equal(user.openAiAdsMeasurement.permissionRevokedAt, null);
    await ensureTrialStarted(user.id);
    const row = await prisma.openAiAdsMeasurement.findUniqueOrThrow({
      where: { userId: user.id },
      include: { user: { include: { freeTrial: true, activationMilestone: true, firstPayment: true } } },
    });
    assert.equal(openAiMilestoneEvents(row).events[0]?.kind, "trial_started");
    const restored = await auth.handler(
      new Request("https://app.simplepost.social/api/auth/get-session", {
        headers: { cookie, "user-agent": "SimplePost/11 CFNetwork/1 Darwin/1" },
      }),
    );
    assert.equal(restored.status, 200);
    const restoredMeasurement = await prisma.openAiAdsMeasurement.findUniqueOrThrow({ where: { userId: user.id } });
    assert.ok(restoredMeasurement.permissionRevokedAt, "Restored iOS sessions stop sharing for existing accounts");

    await login(iosEmail, { "x-simplepost-client": "ios" });
    const iosAccount = await prisma.user.findUniqueOrThrow({
      where: { email: iosEmail },
      include: { openAiAdsMeasurement: true },
    });
    assert.ok(iosAccount.openAiAdsMeasurement?.permissionRevokedAt, "New iOS signups start with sharing disabled");
    await login(iosEmail);
    const returningIOS = await prisma.openAiAdsMeasurement.findUniqueOrThrow({ where: { userId: iosAccount.id } });
    assert.ok(returningIOS.permissionRevokedAt, "Switching to the website preserves the iOS privacy setting");
    await syncAdsPermission(user.id, "", false);
    await login();
    const revoked = await prisma.openAiAdsMeasurement.findUniqueOrThrow({ where: { userId: user.id } });
    assert.ok(revoked.permissionRevokedAt);
    assert.equal(revoked.clickReference, null);
    // eslint-disable-next-line no-console
    console.log(
      "PASS web enrollment and milestone delivery, iOS signup and session restoration, and persistent account opt-outs",
    );
  } finally {
    globalThis.fetch = originalFetch;
    await prisma.user.deleteMany({ where: { email: { in: [email, iosEmail] } } });
    await prisma.$disconnect();
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
