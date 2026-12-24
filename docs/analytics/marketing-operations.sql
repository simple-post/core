-- psql -v from=YYYY-MM-DD -v until=YYYY-MM-DD -v eur_usd=1.00 -f docs/analytics/marketing-operations.sql
-- until is exclusive. Money is reported in invoice minor units or estimated USD.
-- eur_usd converts EUR revenue to USD for the X cost share; use the month's average rate.
BEGIN READ ONLY;
SET LOCAL TIME ZONE 'UTC';

-- 1. Destination outcomes. One row per post and account: a retry replaces the earlier
--    result and adds to attempts. Founder, admin and analytics-excluded accounts are
--    shown as account_group = internal, never mixed with customers.
SELECT date_trunc('week', "occurredAt")::date AS week_utc,
       CASE WHEN coalesce((properties->>'internal')::boolean, false) THEN 'internal' ELSE 'customer' END AS account_group,
       properties->>'platform' AS network, properties->>'outcome' AS outcome,
       coalesce(properties->>'reason', 'none') AS reason, count(*) AS destination_results,
       sum(coalesce((properties->>'attempts')::integer, 1)) AS attempts
FROM funnel_event
WHERE kind = 'publish_destination' AND "occurredAt" >= :'from'::date AND "occurredAt" < :'until'::date
GROUP BY 1, 2, 3, 4, 5 ORDER BY 1, 2, 3, 6 DESC;

-- 2. Per-account publishing volume and failure share, p50 and p90 by week.
WITH per_account AS (
  SELECT date_trunc('week', "occurredAt")::date AS week_utc, "userId",
         CASE WHEN coalesce((properties->>'internal')::boolean, false) THEN 'internal' ELSE 'customer' END AS account_group,
         count(*) AS destination_results,
         avg(CASE WHEN properties->>'outcome' = 'failed' THEN 1.0 ELSE 0.0 END) AS failed_share,
         avg(CASE WHEN properties->>'outcome' = 'succeeded' THEN 0.0 ELSE 1.0 END) AS not_fully_succeeded_share
  FROM funnel_event
  WHERE kind = 'publish_destination' AND "occurredAt" >= :'from'::date AND "occurredAt" < :'until'::date
  GROUP BY 1, 2, 3
)
SELECT week_utc, account_group, count(*) AS publishing_accounts,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY destination_results) AS p50_results_per_account,
       percentile_cont(0.9) WITHIN GROUP (ORDER BY destination_results) AS p90_results_per_account,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY failed_share) AS p50_failed_share,
       percentile_cont(0.9) WITHIN GROUP (ORDER BY failed_share) AS p90_failed_share,
       percentile_cont(0.9) WITHIN GROUP (ORDER BY not_fully_succeeded_share) AS p90_failed_or_partial_share
FROM per_account GROUP BY 1, 2 ORDER BY 1, 2;

-- 3. X requests by month and plan held at the time. Only requests X accepted are priced;
--    rejected and unanswered requests are counted beside them. Prices: docs.x.com pricing,
--    checked 2026-12-07, same values as X_REQUEST_PRICES_USD in scheduler/lib/analytics/x-requests.ts.
--    Rows of the older x_create_request kind (7 Dec rollout until this change) were counted
--    before sending and include rejected requests; they are reported as legacy_attempts only.
WITH requests AS (
  SELECT date_trunc('month', "occurredAt")::date AS month_utc, "userId",
         coalesce(properties->>'planAtTime', 'unknown') AS plan_at_time,
         coalesce((properties->>'internal')::boolean, false) AS internal,
         properties->>'endpoint' AS endpoint, properties->>'outcome' AS outcome,
         CASE properties->>'endpoint'
           WHEN 'post_create' THEN CASE WHEN properties->>'hasUrl' = 'true' THEN 0.200 ELSE 0.015 END
           WHEN 'repost' THEN 0.015
           WHEN 'user_lookup' THEN 0.010
           WHEN 'analytics_read' THEN 0.005 * coalesce((properties->>'resources')::numeric, 0)
           ELSE 0 END AS list_price_usd
  FROM funnel_event
  WHERE kind = 'x_api_request' AND "occurredAt" >= :'from'::date AND "occurredAt" < :'until'::date
)
SELECT month_utc, plan_at_time, CASE WHEN internal THEN 'internal' ELSE 'customer' END AS account_group, endpoint,
       count(*) FILTER (WHERE outcome = 'accepted') AS accepted_requests,
       count(*) FILTER (WHERE outcome = 'rejected') AS rejected_requests,
       count(*) FILTER (WHERE outcome = 'unknown') AS unanswered_requests,
       count(DISTINCT "userId") AS accounts,
       sum(list_price_usd) FILTER (WHERE outcome = 'accepted') AS estimated_cost_usd,
       NULL::bigint AS legacy_attempts_counted_before_sending
FROM requests GROUP BY 1, 2, 3, 4
UNION ALL
SELECT date_trunc('month', "occurredAt")::date, 'unknown', 'customer', 'legacy_post_create_attempts',
       NULL, NULL, NULL, count(DISTINCT "userId"), NULL, count(*)
FROM funnel_event
WHERE kind = 'x_create_request' AND "occurredAt" >= :'from'::date AND "occurredAt" < :'until'::date
GROUP BY 1
ORDER BY 1, 2, 3, 4;

-- 4. X cost as a share of net revenue, per month and plan held at the time. Net revenue is
--    paid invoices less tax and refunds, before Stripe fees (take fees from Stripe). A daily
--    check sends a Telegram alert when estimated X cost reaches 30% of net revenue over the trailing
--    30 days (POST /api/internal/x-cost/check).
WITH cost AS (
  SELECT date_trunc('month', "occurredAt")::date AS month_utc, coalesce(properties->>'planAtTime', 'unknown') AS plan,
         sum(CASE properties->>'endpoint'
               WHEN 'post_create' THEN CASE WHEN properties->>'hasUrl' = 'true' THEN 0.200 ELSE 0.015 END
               WHEN 'repost' THEN 0.015
               WHEN 'user_lookup' THEN 0.010
               WHEN 'analytics_read' THEN 0.005 * coalesce((properties->>'resources')::numeric, 0)
               ELSE 0 END) AS x_cost_usd
  FROM funnel_event
  WHERE kind = 'x_api_request' AND properties->>'outcome' = 'accepted'
    AND NOT coalesce((properties->>'internal')::boolean, false)
    AND "occurredAt" >= :'from'::date AND "occurredAt" < :'until'::date
  GROUP BY 1, 2
), revenue AS (
  SELECT date_trunc('month', "occurredAt")::date AS month_utc, plan,
         sum(amount_minor * CASE WHEN currency = 'eur' THEN :'eur_usd'::numeric ELSE 1 END) / 100 AS net_revenue_usd
  FROM (
    SELECT "occurredAt" + month_offset * interval '1 month' AS "occurredAt",
           properties->>'plan' AS plan, properties->>'currency' AS currency,
           ((properties->>'amountPaid')::numeric - coalesce((properties->>'amountTax')::numeric, 0)) / months AS amount_minor
    FROM funnel_event
    CROSS JOIN LATERAL (SELECT CASE WHEN properties->>'interval' = 'yearly' THEN 12 ELSE 1 END AS months) term
    CROSS JOIN LATERAL generate_series(0, months-1) AS month_offset
    WHERE kind = 'invoice_paid' AND "occurredAt" >= :'from'::date - interval '1 year' AND "occurredAt" < :'until'::date
    UNION ALL
    SELECT "occurredAt", coalesce(properties->>'planAtTime', 'unknown'), properties->>'currency',
           -(properties->>'amountRefunded')::numeric
    FROM funnel_event WHERE kind = 'refund_recorded'
  ) money
  WHERE "occurredAt" >= :'from'::date AND "occurredAt" < :'until'::date
  GROUP BY 1, 2
)
SELECT coalesce(c.month_utc, r.month_utc) AS month_utc, coalesce(c.plan, r.plan) AS plan_at_time,
       coalesce(c.x_cost_usd, 0) AS x_cost_usd, coalesce(r.net_revenue_usd, 0) AS net_revenue_usd,
       round(100 * coalesce(c.x_cost_usd, 0) / nullif(r.net_revenue_usd, 0), 1) AS x_cost_share_pct,
       coalesce(c.x_cost_usd, 0) >= 0.30 * coalesce(r.net_revenue_usd, 0) AND coalesce(c.x_cost_usd, 0) > 0 AS at_or_over_30_pct
FROM cost c FULL JOIN revenue r ON r.month_utc = c.month_utc AND r.plan = c.plan
ORDER BY 1, 2;

-- 5. Cash ledger by month and currency. Gross receipts, tax, promotions (discounts on paid
--    invoices), refunds and comps (paid-plan invoices fully covered by a discount) are separate.
WITH ledger AS (
  SELECT date_trunc('month', "occurredAt")::date AS month_utc, properties->>'currency' AS currency, kind,
         coalesce((properties->>'amountPaid')::bigint, 0) AS paid,
         coalesce((properties->>'amountTax')::bigint, 0) AS tax,
         coalesce((properties->>'amountDiscount')::bigint, 0) AS discount,
         coalesce((properties->>'amountRefunded')::bigint, 0) AS refunded,
         coalesce((properties->>'promotion')::boolean, false) AS promotion
  FROM funnel_event
  WHERE kind IN ('invoice_paid', 'invoice_comped', 'refund_recorded')
    AND "occurredAt" >= :'from'::date AND "occurredAt" < :'until'::date
)
SELECT month_utc, currency,
       count(*) FILTER (WHERE kind = 'invoice_paid') AS paid_invoices,
       sum(paid) FILTER (WHERE kind = 'invoice_paid') AS gross_receipts_minor,
       sum(tax) FILTER (WHERE kind = 'invoice_paid') AS tax_minor,
       count(*) FILTER (WHERE kind = 'invoice_paid' AND promotion) AS promoted_invoices,
       sum(discount) FILTER (WHERE kind = 'invoice_paid') AS promotion_discount_minor,
       count(*) FILTER (WHERE kind = 'refund_recorded') AS refunds,
       sum(refunded) FILTER (WHERE kind = 'refund_recorded') AS refunds_minor,
       count(*) FILTER (WHERE kind = 'invoice_comped') AS comped_invoices,
       sum(discount) FILTER (WHERE kind = 'invoice_comped') AS comped_list_value_minor,
       coalesce(sum(paid) FILTER (WHERE kind = 'invoice_paid'), 0) - coalesce(sum(tax) FILTER (WHERE kind = 'invoice_paid'), 0)
         - coalesce(sum(refunded) FILTER (WHERE kind = 'refund_recorded'), 0) AS net_cash_before_fees_minor
FROM ledger GROUP BY 1, 2 ORDER BY 1, 2;

-- 6. Estimated MRR for current active subscriptions at :until. Use the latest non-proration
--    invoice less tax, spreading annual receipts across twelve months. A plan or cadence switch
--    without a new full invoice remains unmatched. Comped subscriptions add no MRR.
WITH latest AS (
  SELECT DISTINCT ON (f."userId") f."userId", f.kind, f.properties
  FROM funnel_event f
  WHERE f.kind IN ('invoice_paid', 'invoice_comped')
    AND f."occurredAt" >= :'until'::date - CASE WHEN f.properties->>'interval' = 'yearly'
      THEN interval '1 year 5 days' ELSE interval '35 days' END
    AND f."occurredAt" < :'until'::date
    AND coalesce(f.properties->>'billingReason', 'subscription_cycle') IN ('subscription_cycle', 'subscription_create')
  ORDER BY f."userId", f."occurredAt" DESC
)
SELECT s."planKey" AS plan, coalesce(l.properties->>'currency', 'none') AS currency,
       count(*) FILTER (WHERE l.kind = 'invoice_paid') AS paying_subscriptions,
       count(*) FILTER (WHERE l.kind = 'invoice_comped') AS comped_subscriptions,
       count(*) FILTER (WHERE l.kind = 'invoice_paid' AND coalesce((l.properties->>'promotion')::boolean, false)) AS on_promotion,
       count(*) FILTER (WHERE l."userId" IS NULL) AS active_without_recent_invoice,
       sum(((l.properties->>'amountPaid')::numeric - coalesce((l.properties->>'amountTax')::numeric, 0))
           / CASE WHEN l.properties->>'interval' = 'yearly' THEN 12 ELSE 1 END)
         FILTER (WHERE l.kind = 'invoice_paid') AS mrr_minor
FROM user_subscription s
JOIN "user" u ON u.id = s."userId" AND NOT u."isAdmin" AND NOT u."analyticsExcluded"
LEFT JOIN latest l ON l."userId" = s."userId"
  AND coalesce(l.properties->>'plan', s."planKey") = s."planKey"
  AND coalesce(l.properties->>'interval', 'monthly') = coalesce(s."billingInterval", 'monthly')
WHERE s.status IN ('active', 'past_due') AND s."planKey" IS NOT NULL
GROUP BY 1, 2 ORDER BY 1, 2;

-- 7. Entitlements now (current state, not :until). Each account is counted once, in the
--    first matching group. Support overrides and trial bonuses are labelled separately.
SELECT access, count(*) AS accounts,
       count(*) FILTER (WHERE posts_override) AS with_support_post_override,
       count(*) FILTER (WHERE trial_bonus) AS with_trial_bonus_posts
FROM (
  SELECT CASE
           WHEN u."isAdmin" OR u."analyticsExcluded" THEN 'internal'
           WHEN s.status IN ('active', 'past_due') AND s."planKey" IS NOT NULL AND comp.kind = 'invoice_comped' THEN 'comped_' || s."planKey"
           WHEN s.status IN ('active', 'past_due') AND s."planKey" IS NOT NULL THEN 'paid_' || s."planKey"
           WHEN s.status = 'trialing' THEN 'stripe_trial'
           WHEN t."expiresAt" > now() THEN 'free_trial'
           WHEN s.status IS NOT NULL THEN 'subscription_' || s.status
           ELSE 'no_access'
         END AS access,
         s."postsPerMonthOverride" IS NOT NULL AS posts_override,
         coalesce(t."bonusPostsPerPlatform", 0) > 0 AS trial_bonus
  FROM "user" u
  LEFT JOIN user_subscription s ON s."userId" = u.id
  LEFT JOIN free_trial t ON t."userId" = u.id
  LEFT JOIN LATERAL (
    SELECT f.kind FROM funnel_event f
    WHERE f."userId" = u.id AND f.kind IN ('invoice_paid', 'invoice_comped')
    ORDER BY f."occurredAt" DESC LIMIT 1
  ) comp ON TRUE
) accounts
GROUP BY 1 ORDER BY 1;
COMMIT;
