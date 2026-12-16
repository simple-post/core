// Read lazily so startup validation and local test settings take effect.
export const hostedConfig = {
  get APPLE_SIGN_IN_KEY_ID() {
    return process.env.APPLE_SIGN_IN_KEY_ID;
  },
  get APPLE_SIGN_IN_PRIVATE_KEY() {
    return process.env.APPLE_SIGN_IN_PRIVATE_KEY;
  },
  get APPLE_SIGN_IN_TEAM_ID() {
    return process.env.APPLE_SIGN_IN_TEAM_ID;
  },
  get BLUESKY_CLIENT_ID() {
    return process.env.BLUESKY_CLIENT_ID;
  },
  get BLUESKY_CLIENT_PRIVATE_JWK() {
    return process.env.BLUESKY_CLIENT_PRIVATE_JWK;
  },
  get BLUESKY_CLIENT_SECRET() {
    return process.env.BLUESKY_CLIENT_SECRET;
  },
  get BLUESKY_OAUTH_ISSUER() {
    return process.env.BLUESKY_OAUTH_ISSUER;
  },
  get EXPERIMENT_INGEST_ENABLED() {
    return process.env.EXPERIMENT_INGEST_ENABLED;
  },
  get FACEBOOK_CLIENT_ID() {
    return process.env.FACEBOOK_CLIENT_ID;
  },
  get FACEBOOK_CLIENT_SECRET() {
    return process.env.FACEBOOK_CLIENT_SECRET;
  },
  get GLOBAL_FEATURES() {
    return process.env.GLOBAL_FEATURES;
  },
  get GOOGLE_CLIENT_ID() {
    return process.env.GOOGLE_CLIENT_ID;
  },
  get GOOGLE_CLIENT_SECRET() {
    return process.env.GOOGLE_CLIENT_SECRET;
  },
  get HOMEPAGE_EXPERIMENT_SECRET() {
    return process.env.HOMEPAGE_EXPERIMENT_SECRET;
  },
  get INSTAGRAM_CLIENT_ID() {
    return process.env.INSTAGRAM_CLIENT_ID;
  },
  get INSTAGRAM_CLIENT_SECRET() {
    return process.env.INSTAGRAM_CLIENT_SECRET;
  },
  get LINKEDIN_CLIENT_ID() {
    return process.env.LINKEDIN_CLIENT_ID;
  },
  get LINKEDIN_CLIENT_SECRET() {
    return process.env.LINKEDIN_CLIENT_SECRET;
  },
  get LOG_LEVEL() {
    return process.env.LOG_LEVEL;
  },
  get LOG_TELEGRAM_BOT_TOKEN() {
    return process.env.LOG_TELEGRAM_BOT_TOKEN;
  },
  get LOG_TELEGRAM_CHAT_ID() {
    return process.env.LOG_TELEGRAM_CHAT_ID;
  },
  get LOG_TELEGRAM_DISABLED() {
    return process.env.LOG_TELEGRAM_DISABLED;
  },
  get MUSE_REVIEW_LOGIN_PASSWORD() {
    return process.env.MUSE_REVIEW_LOGIN_PASSWORD;
  },
  get OPENAI_ADS_MEASUREMENT_ENABLED() {
    return process.env.OPENAI_ADS_MEASUREMENT_ENABLED;
  },
  get OPENAI_ADS_PIXEL_ID() {
    return process.env.OPENAI_ADS_PIXEL_ID;
  },
  get OPENAI_CONVERSIONS_API_KEY() {
    return process.env.OPENAI_CONVERSIONS_API_KEY;
  },
  get OTEL_DEPLOYMENT_ENVIRONMENT() {
    return process.env.OTEL_DEPLOYMENT_ENVIRONMENT;
  },
  get OTEL_EXPORTER_OTLP_ENDPOINT() {
    return process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  },
  get OTEL_LOG_LEVEL() {
    return process.env.OTEL_LOG_LEVEL;
  },
  get OTEL_METRIC_EXPORT_INTERVAL() {
    return process.env.OTEL_METRIC_EXPORT_INTERVAL;
  },
  get OTEL_SERVICE_NAME() {
    return process.env.OTEL_SERVICE_NAME;
  },
  get OTEL_SERVICE_VERSION() {
    return process.env.OTEL_SERVICE_VERSION;
  },
  get PARTNER_LINK_SECRET() {
    return process.env.PARTNER_LINK_SECRET;
  },
  get PHOTO_VIDEO_ENABLED() {
    return process.env.PHOTO_VIDEO_ENABLED;
  },
  get PINTEREST_CLIENT_ID() {
    return process.env.PINTEREST_CLIENT_ID;
  },
  get PINTEREST_CLIENT_SECRET() {
    return process.env.PINTEREST_CLIENT_SECRET;
  },
  get POST_MEDIA_SECRET() {
    return process.env.POST_MEDIA_SECRET;
  },
  get RESEND_FROM_ADDRESS() {
    return process.env.RESEND_FROM_ADDRESS;
  },
  get S3_STORAGE_BASE_URL() {
    return process.env.S3_STORAGE_BASE_URL;
  },
  get S3_STORAGE_BUCKET() {
    return process.env.S3_STORAGE_BUCKET;
  },
  get S3_STORAGE_ENDPOINT() {
    return process.env.S3_STORAGE_ENDPOINT;
  },
  get STRIPE_BILLING_PORTAL_CONFIGURATION_ID() {
    return process.env.STRIPE_BILLING_PORTAL_CONFIGURATION_ID;
  },
  get THREADS_CLIENT_ID() {
    return process.env.THREADS_CLIENT_ID;
  },
  get THREADS_CLIENT_SECRET() {
    return process.env.THREADS_CLIENT_SECRET;
  },
  get TIKTOK_CLIENT_KEY() {
    return process.env.TIKTOK_CLIENT_KEY;
  },
  get TIKTOK_CLIENT_SECRET() {
    return process.env.TIKTOK_CLIENT_SECRET;
  },
  get VIDEO_DEPTH_TOKEN() {
    return process.env.VIDEO_DEPTH_TOKEN;
  },
  get VIDEO_DEPTH_URL() {
    return process.env.VIDEO_DEPTH_URL;
  },
  get X_CLIENT_ID() {
    return process.env.X_CLIENT_ID;
  },
  get X_CLIENT_SECRET() {
    return process.env.X_CLIENT_SECRET;
  },
  get YOUTUBE_CLIENT_ID() {
    return process.env.YOUTUBE_CLIENT_ID;
  },
  get YOUTUBE_CLIENT_SECRET() {
    return process.env.YOUTUBE_CLIENT_SECRET;
  },
};
