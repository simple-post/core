-- Anonymous receipts are pruned after 24 hours. Restrict this operational
-- check to the same rolling interval. A transfer can fail and later recover.
SELECT platform, source, origin, arm, placement,
  count(*) AS received, count("savedAt") AS local_saves,
  count("failedAt") AS save_errors, count("retrievedAt") AS retrieved,
  count("appliedAt") AS applied, count("connectingAt") AS setup_started,
  count("returnedAt") AS setup_returned, count("cancelledAt") AS setup_cancelled,
  count(*) FILTER (WHERE "connectingAt" IS NOT NULL AND "returnedAt" IS NULL) AS setup_without_return
FROM preview_transfer
WHERE "receivedAt" >= (now() AT TIME ZONE 'UTC') - interval '24 hours'
GROUP BY platform, source, origin, arm, placement
ORDER BY platform, source, origin, arm, placement;
