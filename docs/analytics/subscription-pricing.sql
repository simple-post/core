-- Run read-only. UTC event dates, exclusive upper bounds, money in minor currency units.
-- Keep successful checkout returns separate from collected cash and invoice retries.
WITH events AS (
  SELECT date_trunc('month', e."occurredAt") AS month, e."userId", e.kind,
         coalesce(e.properties->>'plan', e.properties->>'planAtTime', 'unknown') AS plan,
         coalesce(e.properties->>'interval', e.properties->>'intervalAtTime', 'unknown') AS cadence,
         coalesce(e.properties->>'currency', 'unknown') AS currency,
         coalesce(e.properties->>'resource', e.properties->>'method', '') AS resource,
         coalesce(e.properties->>'outcome', e.properties->>'status', '') AS outcome,
         coalesce(e.properties->>'billingReason', '') AS reason,
         e.properties AS p
  FROM funnel_event e JOIN "user" u ON u.id = e."userId"
  WHERE NOT (u."isAdmin" OR u."analyticsExcluded")
    AND e."occurredAt" >= date_trunc('month', now() AT TIME ZONE 'UTC') - interval '12 months'
    AND e."occurredAt" < now() AT TIME ZONE 'UTC'
)
SELECT month, plan, cadence, currency, kind, reason, resource, outcome,
       count(*) AS events, count(DISTINCT "userId") AS accounts,
       sum((p->>'used')::numeric) FILTER (WHERE kind='usage_recorded') AS units,
       sum((p->>'amountPaid')::numeric) FILTER (WHERE kind='invoice_paid') AS collected,
       sum((p->>'amountTax')::numeric) FILTER (WHERE kind='invoice_paid') AS tax,
       sum((p->>'amountDiscount')::numeric) FILTER (WHERE kind IN ('invoice_comped','invoice_paid')) AS discounts,
       sum((p->>'amountRefunded')::numeric) FILTER (WHERE kind='refund_recorded') AS refunded
FROM events
GROUP BY month, plan, cadence, currency, kind, reason, resource, outcome
ORDER BY month DESC, plan, cadence, kind;

-- Current subscriptions and scheduled cancellations. No retrospective inference for unmapped rows.
SELECT s."planKey", s."billingInterval", s."billingCurrency", s.status,
       count(*) AS accounts, count(*) FILTER (WHERE s."cancelAtPeriodEnd") AS pending_cancellations
FROM user_subscription s JOIN "user" u ON u.id=s."userId"
WHERE NOT (u."isAdmin" OR u."analyticsExcluded")
GROUP BY 1,2,3,4 ORDER BY 1,2,3,4;
