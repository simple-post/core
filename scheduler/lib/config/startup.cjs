function validateStartup(env = process.env) {
  if (!["dev", "prod"].includes(env.APP_ENV)) throw new Error("Invalid APP_ENV");
  // The standalone SDK reads the child process environment for uploads and URL ownership.
  // Production bucket, endpoint and credentials are supplied by Leyna.
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- This CommonJS startup check runs before the app loader.
  const storage = require("./storage.json")[env.APP_ENV];
  const settings = { ...env, ...storage };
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
    "S3_STORAGE_REGION",
    "S3_STORAGE_BUCKET",
    "S3_STORAGE_BASE_URL",
    "S3_STORAGE_ENDPOINT",
  ]) {
    if (!settings[key]?.trim()) throw new Error("Missing " + key);
  }
  if (!URL.canParse(env.DATABASE_URL) || !/^postgres(ql)?:\/\//.test(env.DATABASE_URL))
    throw new Error("Invalid DATABASE_URL");
  if (env.BETTER_AUTH_SECRET.length < 32) throw new Error("Invalid BETTER_AUTH_SECRET");
  if (!env.STRIPE_SECRET_KEY.startsWith(env.APP_ENV === "dev" ? "sk_test_" : "sk_live_"))
    throw new Error("Stripe mode does not match APP_ENV");
  for (const key of ["S3_STORAGE_BASE_URL", "S3_STORAGE_ENDPOINT"]) {
    if (URL.parse(settings[key])?.protocol !== "https:") throw new Error("Invalid " + key);
  }
  Object.assign(env, storage);
}
module.exports = { validateStartup };
