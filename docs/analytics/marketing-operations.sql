-- psql -v from=YYYY-MM-DD -v until=YYYY-MM-DD -f docs/analytics/marketing-operations.sql
-- until is exclusive. Money is reported in invoice minor units or estimated USD.
BEGIN READ ONLY;
SET LOCAL TIME ZONE 'UTC';

SELECT date_trunc('week', "occurredAt")::date AS week_utc,
       properties->>'platform' AS network, properties->>'outcome' AS outcome,
       coalesce(properties->>'reason', 'none') AS reason, count(*) AS destination_results
FROM funnel_event
WHERE kind = 'publish_destination' AND "occurredAt" >= :'from'::date AND "occurredAt" < :'until'::date
GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 5 DESC;

WITH account_costs AS (
  SELECT f."userId", coalesce(s."planKey", 'none') AS current_plan,
         count(*) FILTER (WHERE f.properties->>'hasUrl' = 'true') AS with_url,
         count(*) FILTER (WHERE f.properties->>'hasUrl' = 'false') AS without_url
  FROM funnel_event f LEFT JOIN user_subscription s ON s."userId" = f."userId"
  WHERE f.kind = 'x_create_request' AND f."occurredAt" >= :'from'::date AND f."occurredAt" < :'until'::date
  GROUP BY 1, 2
), estimated AS (
  SELECT *, 0.200 * with_url + 0.015 * without_url AS create_cost_usd,
         0.200 * (with_url + without_url) AS observed_volume_all_link_usd
  FROM account_costs
)
SELECT current_plan, count(*) AS accounts_with_x_activity, sum(with_url) AS with_url, sum(without_url) AS without_url,
       sum(create_cost_usd) AS estimated_create_cost_usd,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY create_cost_usd) AS median_active_estimated_usd,
       percentile_cont(0.9) WITHIN GROUP (ORDER BY create_cost_usd) AS p90_active_estimated_usd,
       percentile_cont(0.9) WITHIN GROUP (ORDER BY observed_volume_all_link_usd) AS p90_all_link_at_observed_volume_usd
FROM estimated GROUP BY 1 ORDER BY 1;

SELECT date_trunc('month', "occurredAt")::date AS month_utc, properties->>'currency' AS currency,
       properties->>'plan' AS plan, properties->>'billingReason' AS billing_reason,
       count(*) AS positive_live_invoices, sum((properties->>'amountPaid')::integer) AS gross_receipts_minor
FROM funnel_event
WHERE kind = 'invoice_paid' AND "occurredAt" >= :'from'::date AND "occurredAt" < :'until'::date
GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4;
COMMIT;
