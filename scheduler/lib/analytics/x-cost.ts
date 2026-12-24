import { PLAN_KEYS } from "@/lib/billing/plans";
import { createLogger } from "@/lib/logger";
import { sendTelegramOperatorAlert } from "@/lib/logger/telegram";
import { prisma } from "@/lib/prisma";

import { X_COST_ALERT_SHARE, X_REQUEST_PRICES_USD } from "./x-requests";

const log = createLogger("analytics:x-cost");
const DAY = 86_400_000;
const PAID_PLANS = new Set(PLAN_KEYS as readonly string[]);

export interface XCostRow {
  /** Plan held when the request or payment happened. */
  plan: string;
  /** Estimated X list-price cost of accepted requests by external accounts, in USD. */
  xCostUsd: number;
  /** Paid invoices less tax and refunds, in minor units, all currencies summed at par. */
  netRevenueMinor: number;
  /** Estimated cost of founder, admin and analytics-excluded accounts, kept out of the share. */
  internalXCostUsd: number;
}

export interface XCostLine extends XCostRow {
  share: number | null;
  breached: boolean;
}

function line(row: XCostRow, alertShare: number, paidOnly: boolean): XCostLine {
  const revenueUsd = row.netRevenueMinor / 100;
  const share = revenueUsd > 0 ? row.xCostUsd / revenueUsd : row.xCostUsd > 0 ? Number.POSITIVE_INFINITY : null;
  return { ...row, share, breached: (!paidOnly || PAID_PLANS.has(row.plan)) && share !== null && share >= alertShare };
}

/**
 * Compare X cost with net revenue per plan held at the time, and for all accounts together.
 * Trial and unpaid cost has no revenue of its own, so it is only judged in the total, against
 * all paid revenue. EUR and USD are summed at par: EUR is worth more than USD, so this
 * understates revenue and errs toward alerting.
 */
export function evaluateXCost(rows: XCostRow[], alertShare = X_COST_ALERT_SHARE) {
  const plans = rows.map((row) => line(row, alertShare, true)).sort((a, b) => a.plan.localeCompare(b.plan));
  const total = line(
    {
      plan: "all",
      xCostUsd: rows.reduce((sum, row) => sum + row.xCostUsd, 0),
      netRevenueMinor: rows.reduce((sum, row) => sum + row.netRevenueMinor, 0),
      internalXCostUsd: rows.reduce((sum, row) => sum + row.internalXCostUsd, 0),
    },
    alertShare,
    false,
  );
  return { plans, total, breached: total.breached || plans.some((plan) => plan.breached) };
}

/** Trailing window, so monthly renewals are not split by calendar boundaries. */
export async function xCostByPlan(end: Date, days = 30): Promise<XCostRow[]> {
  const start = new Date(end.getTime() - days * DAY).toISOString();
  const until = end.toISOString();
  const earliestAnnual = new Date(+end - (days + 366) * DAY).toISOString();
  const p = X_REQUEST_PRICES_USD;
  const rows = await prisma.$queryRaw<
    Array<{ plan: string; x_cost_usd: number; internal_x_cost_usd: number; net_revenue_minor: number }>
  >`
    WITH requests AS (
      SELECT coalesce(properties->>'planAtTime', 'unknown') AS plan,
             coalesce((properties->>'internal')::boolean, false) AS internal,
             CASE properties->>'endpoint'
               WHEN 'post_create' THEN CASE WHEN properties->>'hasUrl' = 'true'
                 THEN ${p.postCreateWithUrl}::numeric ELSE ${p.postCreate}::numeric END
               WHEN 'repost' THEN ${p.repost}::numeric
               WHEN 'user_lookup' THEN ${p.userLookup}::numeric
               WHEN 'analytics_read'
                 THEN ${p.analyticsReadPerResource}::numeric * coalesce((properties->>'resources')::numeric, 0)
               ELSE 0 END AS cost
      FROM funnel_event
      WHERE kind = 'x_api_request' AND properties->>'outcome' = 'accepted'
        AND "occurredAt" >= ${start}::timestamp AND "occurredAt" < ${until}::timestamp
    ), revenue AS (
      SELECT properties->>'plan' AS plan,
             ((properties->>'amountPaid')::numeric - coalesce((properties->>'amountTax')::numeric, 0)) *
             CASE WHEN properties->>'interval'='yearly' THEN
               extract(epoch FROM least("occurredAt"+interval '1 year',${until}::timestamp)-greatest("occurredAt",${start}::timestamp)) /
               extract(epoch FROM ("occurredAt"+interval '1 year')-"occurredAt")
             ELSE 1 END AS amount
      FROM funnel_event
      WHERE kind = 'invoice_paid' AND "occurredAt" >= ${earliestAnnual}::timestamp AND "occurredAt" < ${until}::timestamp
        AND (CASE WHEN properties->>'interval'='yearly' THEN "occurredAt"+interval '1 year'>${start}::timestamp ELSE "occurredAt">=${start}::timestamp END)
      UNION ALL
      SELECT coalesce(properties->>'planAtTime', 'unknown'), -(properties->>'amountRefunded')::numeric
      FROM funnel_event
      WHERE kind = 'refund_recorded' AND "occurredAt" >= ${start}::timestamp AND "occurredAt" < ${until}::timestamp
    ), plans AS (SELECT plan FROM requests UNION SELECT plan FROM revenue)
    SELECT plans.plan,
           coalesce((SELECT sum(cost) FROM requests r WHERE r.plan = plans.plan AND NOT r.internal), 0)::float8 AS x_cost_usd,
           coalesce((SELECT sum(cost) FROM requests r WHERE r.plan = plans.plan AND r.internal), 0)::float8 AS internal_x_cost_usd,
           coalesce((SELECT sum(amount) FROM revenue v WHERE v.plan = plans.plan), 0)::float8 AS net_revenue_minor
    FROM plans
  `;
  return rows.map((row) => ({
    plan: row.plan,
    xCostUsd: Number(row.x_cost_usd),
    internalXCostUsd: Number(row.internal_x_cost_usd),
    netRevenueMinor: Number(row.net_revenue_minor),
  }));
}

const percent = (share: number | null) =>
  share === null ? "n/a" : Number.isFinite(share) ? `${Math.round(share * 1000) / 10}%` : "no revenue";
const money = (minor: number) => (minor / 100).toFixed(2);

export function formatXCostAlert(result: ReturnType<typeof evaluateXCost>, end: Date, days: number): string {
  return [
    "SimplePost X cost alert",
    `X cost reached ${Math.round(X_COST_ALERT_SHARE * 100)}% of net revenue in the ${days} days to ${end.toISOString().slice(0, 10)}.`,
    `All accounts: $${result.total.xCostUsd.toFixed(2)} X cost vs ${money(result.total.netRevenueMinor)} net revenue (${percent(result.total.share)})`,
    ...result.plans.map(
      (plan) =>
        `${plan.plan}${plan.breached ? " (over)" : ""}: $${plan.xCostUsd.toFixed(2)} vs ${money(plan.netRevenueMinor)} (${percent(plan.share)})`,
    ),
    `Internal accounts, not in the share: $${result.total.internalXCostUsd.toFixed(2)}`,
    "Estimate at X list prices. Reconcile with the X Developer Console bill.",
  ].join("\n");
}

export async function checkXCostAlert(end = new Date(), days = 30) {
  const result = evaluateXCost(await xCostByPlan(end, days));
  let alerted = false;
  if (result.breached) {
    log.warn(
      {
        errorCode: "x_cost_threshold_reached",
        share: result.total.share,
        plans: result.plans.filter((plan) => plan.breached).map((plan) => plan.plan),
      },
      "X cost reached the alert threshold of net revenue",
    );
    alerted = await sendTelegramOperatorAlert(formatXCostAlert(result, end, days));
  }
  return { ...result, alerted, windowDays: days, end: end.toISOString() };
}
