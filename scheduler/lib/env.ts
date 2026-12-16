import { hostedConfig } from "../hosted-config/runtime";
function getRequired(name: string): string {
  const value = getRuntimeEnvironmentVariable(name);
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

/**
 * Read environment variables by dynamic key so Next.js does not replace
 * public values at build time in server bundles. MCP resources are generated
 * on the server and must use the deployment's runtime origin.
 */
function getRuntimeEnvironmentVariable(name: string): string | undefined {
  return process.env[name];
}

export function getBoolean(name: string): boolean {
  return getRuntimeEnvironmentVariable(name)?.toLowerCase() === "true";
}

/**
 * Validate that all critical environment variables are present.
 * Call once at startup (instrumentation.ts) to fail fast on misconfiguration.
 */
export function validateEnv(): void {
  const required = [
    "BETTER_AUTH_SECRET",
    "SCHEDULER_ENCRYPTION_KEY",
    "SCHEDULED_POST_DISPATCH_SECRET",
    "RESEND_API_KEY",
  ];

  const missing = required.filter((name) => !process.env[name]);
  if (missing.length > 0) {
    throw new Error(`Missing required environment variables:\n${missing.map((n) => `  - ${n}`).join("\n")}`);
  }
}

/** Typed accessors for critical environment variables. */
export const env = {
  get BETTER_AUTH_SECRET() {
    return getRequired("BETTER_AUTH_SECRET");
  },
  get SCHEDULER_ENCRYPTION_KEY() {
    return getRequired("SCHEDULER_ENCRYPTION_KEY");
  },
  get SCHEDULED_POST_DISPATCH_SECRET() {
    return getRequired("SCHEDULED_POST_DISPATCH_SECRET");
  },
  get RESEND_API_KEY() {
    return getRequired("RESEND_API_KEY");
  },
  get NEXT_PUBLIC_APP_URL() {
    return getRuntimeEnvironmentVariable("NEXT_PUBLIC_APP_URL") || "http://localhost:3000";
  },
  get RESEND_FROM_ADDRESS() {
    return hostedConfig.RESEND_FROM_ADDRESS || "auth@simplepost.social";
  },
  get BILLING_EMAIL_REPLY_TO() {
    return getRuntimeEnvironmentVariable("BILLING_EMAIL_REPLY_TO") || "support@simplepost.social";
  },
  get BILLING_EMAIL_MONITOR_BCC() {
    return getRuntimeEnvironmentVariable("BILLING_EMAIL_MONITOR_BCC")?.trim() || undefined;
  },
  get QA_PUBLISH_FAILURE_ACCOUNT_ID() {
    return getRuntimeEnvironmentVariable("QA_PUBLISH_FAILURE_ACCOUNT_ID")?.trim() || undefined;
  },
  /**
   * Self-hosted mode: disables all billing and Stripe integration. Every user
   * gets unrestricted access, billing UI is hidden, and Stripe environment
   * variables are not required.
   */
  get SELF_HOSTED() {
    return getBoolean("SELF_HOSTED");
  },
  /**
   * Enables the fixed 123456 demo password for demo@simplepost.social.
   * Should only be set in review/staging environments.
   */
  get ENABLE_OPENAI_TEST_LOGIN() {
    return getBoolean("ENABLE_OPENAI_TEST_LOGIN");
  },
};
