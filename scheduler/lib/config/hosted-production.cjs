// Only the hosted-prod image loads these server settings before startup.
if (process.env.APP_ENV !== "prod") throw new Error("Expected APP_ENV=prod");
process.env.OAUTH_ANALYTICS_SCOPES ??= "facebook,instagram,threads,tiktok";
Object.assign(process.env, {
  OTEL_LOG_LEVEL: "error",
  EXPERIMENT_INGEST_ENABLED: "true",
  LOG_LEVEL: "debug",
  LOG_TELEGRAM_MIN_LEVEL: "error",
  LOG_TELEGRAM_MAX_PER_MINUTE: "50",
  OTEL_EXPORTER_OTLP_PROTOCOL: "http/protobuf",
  OTEL_SERVICE_NAME: "simplepost-scheduler",
  OTEL_DEPLOYMENT_ENVIRONMENT: "production",
  OTEL_RESOURCE_ATTRIBUTES: "service.namespace=simplepost",
  OTEL_TRACES_SAMPLER: "always_on",
  OTEL_METRIC_EXPORT_INTERVAL: "60000",
  OPENAI_ADS_PIXEL_ID: "NMwY7SEU7ohaXDgvYvAbr3",
  OPENAI_ADS_MEASUREMENT_ENABLED: "true",
  PHOTO_VIDEO_ENABLED: "true",
  LOG_TELEGRAM_DISABLED: "false",
});
process.env.OTEL_SERVICE_VERSION = process.env.SOURCE_COMMIT || "unknown";
