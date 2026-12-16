// Hosted release profile. Local development keeps its own settings.
// Load before the existing launcher, including its migration gate.
const required = [
  "STRIPE_SECRET_KEY",
  "POST_MEDIA_SECRET",
  "BILLING_EMAIL_MONITOR_BCC",
  "BETTER_AUTH_SECRET",
  "HOMEPAGE_EXPERIMENT_SECRET",
  "YOUTUBE_CLIENT_SECRET",
  "S3_STORAGE_ACCESS_KEY_ID",
  "S3_STORAGE_SECRET_ACCESS_KEY",
  "DATABASE_URL",
  "RESEND_API_KEY",
  "X_CLIENT_SECRET",
  "GOOGLE_CLIENT_SECRET",
  "TIKTOK_CLIENT_SECRET",
  "SCHEDULER_ENCRYPTION_KEY",
  "SCHEDULED_POST_DISPATCH_SECRET",
  "FACEBOOK_CLIENT_SECRET",
  "LINKEDIN_CLIENT_SECRET",
  "PINTEREST_CLIENT_SECRET",
  "THREADS_CLIENT_SECRET",
  "INSTAGRAM_CLIENT_SECRET",
  "STRIPE_WEBHOOK_SECRET",
  "LOG_TELEGRAM_BOT_TOKEN",
  "BLUESKY_CLIENT_PRIVATE_JWK",
  "MUSE_REVIEW_LOGIN_PASSWORD",
  "PARTNER_LINK_SECRET",
  "OPENAI_CONVERSIONS_API_KEY",
  "VIDEO_DEPTH_TOKEN",
  "LOG_TELEGRAM_CHAT_ID",
  "APPLE_SIGN_IN_PRIVATE_KEY",
  "S3_STORAGE_ENDPOINT",
  "S3_STORAGE_BUCKET",
  "OTEL_EXPORTER_OTLP_ENDPOINT",
  "VIDEO_DEPTH_URL",
  "APPLE_SIGN_IN_TEAM_ID",
  "APPLE_SIGN_IN_KEY_ID",
  "STRIPE_BILLING_PORTAL_CONFIGURATION_ID",
];
const production = {
  OTEL_LOG_LEVEL: "error",
  TIKTOK_CLIENT_KEY: "awvne28duqy3o7ud",
  EXPERIMENT_INGEST_ENABLED: "true",
  YOUTUBE_CLIENT_ID: "555578778355-eqsn7hkpf0e9ms2bi3vsvtkmkbs36o9d.apps.googleusercontent.com",
  FACEBOOK_CLIENT_ID: "1151205170264557",
  S3_STORAGE_REGION: "auto",
  S3_STORAGE_BASE_URL: "https://files.simplepost.social",
  RESEND_FROM_ADDRESS: "Simple Post <auth@simplepost.social>",
  X_CLIENT_ID: "Rl9VcElLcjFjTDhwdm5jbi0yaS06MTpjaQ",
  GOOGLE_CLIENT_ID: "555578778355-eqsn7hkpf0e9ms2bi3vsvtkmkbs36o9d.apps.googleusercontent.com",
  LINKEDIN_CLIENT_ID: "77p2yp9zm7f6kg",
  PINTEREST_CLIENT_ID: "1544364",
  INSTAGRAM_CLIENT_ID: "1458767782086183",
  THREADS_CLIENT_ID: "2145167062973162",
  BLUESKY_CLIENT_SECRET: "",
  BLUESKY_OAUTH_ISSUER: "https://bsky.social",
  ENABLE_OPENAI_TEST_LOGIN: "true",
  STRIPE_BASIC_PRICE_ID: "price_1TndeULx66IN718slx22tN57",
  STRIPE_ADVANCED_PRICE_ID: "price_1TndeVLx66IN718sULtGN9mC",
  STRIPE_PRO_PRICE_ID: "price_1TndeWLx66IN718seE8PcnsR",
  LOG_LEVEL: "debug",
  LOG_TELEGRAM_MIN_LEVEL: "error",
  LOG_TELEGRAM_MAX_PER_MINUTE: "50",
  OTEL_EXPORTER_OTLP_PROTOCOL: "http/protobuf",
  OTEL_SERVICE_NAME: "simplepost-scheduler",
  OTEL_DEPLOYMENT_ENVIRONMENT: "production",
  OTEL_RESOURCE_ATTRIBUTES: "service.namespace=simplepost",
  OTEL_TRACES_SAMPLER: "always_on",
  OTEL_METRIC_EXPORT_INTERVAL: "60000",
  BLUESKY_CLIENT_ID: "https://app.simplepost.social/oauth/client-metadata.json",
  GLOBAL_FEATURES: "IMAGE_FITTING,PLUGIN_EXTENSIONS",
  OPENAI_ADS_PIXEL_ID: "NMwY7SEU7ohaXDgvYvAbr3",
  OPENAI_ADS_MEASUREMENT_ENABLED: "true",
  PHOTO_VIDEO_ENABLED: "true",
  LOG_TELEGRAM_DISABLED: "false",
  OTEL_SERVICE_VERSION: "",
};
// eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires -- Node loads this CommonJS file synchronously before starting Next.
const browser = require("./public.json");

function configure(env) {
  if (env.APP_ENV !== "prod") throw new Error("Expected APP_ENV=prod for this release");
  for (const key of required) {
    if (!env[key]?.trim()) throw new Error("Missing required setting: " + key);
    if (key.endsWith("DATABASE_URL")) {
      let protocol;
      try {
        protocol = new URL(env[key]).protocol;
      } catch {
        /* The protocol check below rejects invalid URLs. */
      }
      if (!["postgresql:", "postgres:"].includes(protocol)) throw new Error("Invalid " + key);
    }
  }
  Object.assign(env, production, browser);
  env.OTEL_SERVICE_VERSION = env.SOURCE_COMMIT || "unknown";
}

module.exports = { configure };
configure(process.env);
