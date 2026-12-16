function validateStartup(env = process.env) {
  if (!["dev", "prod"].includes(env.APP_ENV)) throw new Error("Invalid APP_ENV");
  for (const key of [
    "DATABASE_URL",
    "BETTER_AUTH_SECRET",
    "SCHEDULER_ENCRYPTION_KEY",
    "SCHEDULED_POST_DISPATCH_SECRET",
    "RESEND_API_KEY",
    "STRIPE_SECRET_KEY",
    "STRIPE_WEBHOOK_SECRET",
    "S3_STORAGE_ACCESS_KEY_ID",
    "S3_STORAGE_SECRET_ACCESS_KEY",
  ]) {
    if (!env[key]?.trim()) throw new Error("Missing " + key);
  }
  if (!URL.canParse(env.DATABASE_URL) || !/^postgres(ql)?:\/\//.test(env.DATABASE_URL))
    throw new Error("Invalid DATABASE_URL");
  if (env.BETTER_AUTH_SECRET.length < 32) throw new Error("Invalid BETTER_AUTH_SECRET");
  if (!env.STRIPE_SECRET_KEY.startsWith(env.APP_ENV === "dev" ? "sk_test_" : "sk_live_"))
    throw new Error("Stripe mode does not match APP_ENV");
}
module.exports = { validateStartup };
