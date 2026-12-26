import { createHash, randomUUID } from "node:crypto";

import { env } from "@/lib/env";
import { createLogger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export const FUNNEL_KINDS = [
  "social_connection_link_opened",
  "social_connection_completed",
  "social_connection_started",
  "social_connection_failed",
  "social_connection_cancelled",
  "assistant_authorization_started",
  "assistant_authorization_failed",
  "assistant_authorization_cancelled",
  "tool_call",
  "threads_lookup",
  "post_create_attempted",
  "post_create_rejected",
  "publish_destination",
  "x_create_request",
  "x_api_request",
  "post_step",
  "invoice_paid",
  "invoice_comped",
  "refund_recorded",
  "plan_viewed",
  "plan_changed",
  "usage_recorded",
  "checkout_payment_succeeded",
  "checkout_payment_failed",
  "quota_denied",
  "workspace_created",
  "invite_accepted",
  "checkout_created",
  "checkout_failed",
  "checkout_completed",
  "checkout_expired",
  "invoice_payment_failed",
  "subscription_cancel_requested",
  "subscription_ended",
  "billing_denied",
] as const;
export type FunnelKind = (typeof FUNNEL_KINDS)[number];
type Scalar = string | number | boolean;
const log = createLogger("analytics:funnel");
const KEYS = new Set([
  "outcome",
  "method",
  "platform",
  "tool",
  "reason",
  "plan",
  "interval",
  "previousPlan",
  "previousInterval",
  "used",
  "limit",
  "resource",
  "status",
  "entrypoint",
  "durationMs",
  "requests",
  "postsChecked",
  "maxPages",
  "amountPaid",
  "hasUrl",
  "currency",
  "billingReason",
  "attempt",
  "source",
  "measurementVersion",
  "endpoint",
  "resources",
  "step",
  "interface",
  "amountDiscount",
  "amountTax",
  "amountRefunded",
  "promotion",
]);

/** Reject free-form errors, content, identifiers, credentials and arbitrary URL/query fields. */
export function funnelProperties(values: Record<string, unknown> = {}): Record<string, Scalar> {
  const result: Record<string, Scalar> = {};
  for (const [key, value] of Object.entries(values)) {
    if (!KEYS.has(key)) continue;
    if (typeof value === "boolean") result[key] = value;
    else if (typeof value === "number" && Number.isFinite(value))
      result[key] = Math.max(0, Math.min(value, 1_000_000_000));
    else if (typeof value === "string" && /^[a-zA-Z0-9_.:-]{1,80}$/.test(value)) result[key] = value;
  }
  return result;
}

/** Operational measurement is internal and best effort. Nothing is sent to an external service. */
export async function recordFunnelEvent(
  userId: string,
  kind: FunnelKind,
  options: {
    key?: string;
    channel?: "web" | "mcp" | "billing" | "auth" | "api";
    at?: Date;
    properties?: Record<string, unknown>;
    /**
     * Admin and analytics-excluded accounts are dropped by default. "flag" keeps them with
     * `internal: true` so costs and outcomes can be reported separately instead of lost.
     */
    internalAccounts?: "exclude" | "flag";
    /** Store the plan held when the event happened as `planAtTime` (plan key, "trial" or "none"). */
    planAtTime?: boolean;
    /** With a stable key, keep one row per key holding the latest result and an `attempts` count. */
    keepLatest?: boolean;
  } = {},
): Promise<void> {
  if (env.SELF_HOSTED) return;
  try {
    const id = createHash("md5")
      .update(`funnel:${kind}:${options.key ?? randomUUID()}`)
      .digest("hex");
    const properties = JSON.stringify(funnelProperties({ measurementVersion: "funnel-v2", ...options.properties }));
    const at = options.at ?? new Date();
    const tool = kind === "tool_call";
    const calledAt = tool ? at.toISOString() : null;
    const succeededAt =
      tool && options.properties?.outcome === "succeeded"
        ? new Date(at.getTime() + Number(options.properties?.durationMs ?? 0)).toISOString()
        : null;
    const attemptedAt =
      kind === "post_create_attempted" ||
      (tool && ["create_post", "commit_post_editor_session"].includes(String(options.properties?.tool)))
        ? at.toISOString()
        : null;
    const flagInternal = options.internalAccounts === "flag";
    const planAtTime = options.planAtTime === true;
    const keepLatest = options.keepLatest === true && options.key !== undefined;
    await prisma.$executeRaw`
      WITH account AS (
        SELECT u.id, (u."isAdmin" OR u."analyticsExcluded") AS internal,
          CASE WHEN ${planAtTime} THEN COALESCE(
            (SELECT s."planKey" FROM "user_subscription" s
              WHERE s."userId"=u.id AND s.status IN ('active','trialing','past_due') AND s."planKey" IS NOT NULL),
            CASE WHEN EXISTS (
              SELECT 1 FROM "free_trial" t WHERE t."userId"=u.id AND t."startsAt"<=${at.toISOString()}::timestamp AND t."expiresAt">${at.toISOString()}::timestamp
            ) THEN 'trial' ELSE 'none' END
          ) END AS plan,
          CASE WHEN ${planAtTime} THEN (SELECT s."billingInterval" FROM "user_subscription" s
          WHERE s."userId"=u.id AND s.status IN ('active','trialing','past_due')) END AS cadence
        FROM "user" u
        WHERE u.id=${userId}::text AND (${flagInternal} OR NOT (u."isAdmin" OR u."analyticsExcluded"))
      ), captured AS (
      INSERT INTO "funnel_event" ("id", "userId", "kind", "channel", "occurredAt", "properties")
      SELECT ${id}, a.id, ${kind}, ${options.channel ?? "web"}, ${at.toISOString()}::timestamp,
        ${properties}::jsonb
          || CASE WHEN ${flagInternal} THEN jsonb_build_object('internal', a.internal) ELSE '{}'::jsonb END
          || CASE WHEN ${planAtTime} THEN jsonb_strip_nulls(jsonb_build_object('planAtTime', a.plan,'intervalAtTime',a.cadence)) ELSE '{}'::jsonb END
      FROM account a
      ON CONFLICT (id) DO UPDATE SET
        "properties" = EXCLUDED."properties" || jsonb_build_object(
          'attempts', COALESCE(("funnel_event"."properties"->>'attempts')::integer, 1) + 1),
        "occurredAt" = EXCLUDED."occurredAt"
      WHERE ${keepLatest}
      RETURNING "userId"
      )
      UPDATE activation_milestone a SET
        "firstToolCalledAt"=LEAST(a."firstToolCalledAt",${calledAt}::timestamp),
        "firstToolSucceededAt"=LEAST(a."firstToolSucceededAt",${succeededAt}::timestamp),
        "firstPostAttemptedAt"=LEAST(a."firstPostAttemptedAt",${attemptedAt}::timestamp)
      FROM captured c WHERE a."userId"=c."userId" AND (
        (${calledAt}::timestamp IS NOT NULL AND (a."firstToolCalledAt" IS NULL OR a."firstToolCalledAt">${calledAt}::timestamp)) OR
        (${succeededAt}::timestamp IS NOT NULL AND (a."firstToolSucceededAt" IS NULL OR a."firstToolSucceededAt">${succeededAt}::timestamp)) OR
        (${attemptedAt}::timestamp IS NOT NULL AND (a."firstPostAttemptedAt" IS NULL OR a."firstPostAttemptedAt">${attemptedAt}::timestamp))
      )
    `;
  } catch {
    log.warn({ errorCode: "funnel_capture_failed", kind }, "Optional funnel measurement failed");
  }
}

export function measurementFailure(error: unknown): string {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  return typeof code === "string" && /^[a-zA-Z_0-9]{1,60}$/.test(code) ? code : "unknown_error";
}
