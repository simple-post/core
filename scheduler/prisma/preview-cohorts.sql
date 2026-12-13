-- UTC application cohorts. Each transfer counts once, each account once per
-- group. Exclude staff, pending cohorts from seven-day rates, and unlinked posts.
WITH receipts AS (
  SELECT t.*, date_trunc('week', t."appliedAt") AS week,
    t."appliedAt" <= (now() AT TIME ZONE 'UTC') - interval '7 days' AS mature,
    m."firstPostPublishedAt" AS first_publication
  FROM preview_transfer t
  JOIN "user" u ON u.id=t."userId"
  LEFT JOIN activation_milestone m ON m."userId"=t."userId"
  WHERE NOT (u."isAdmin" OR u."analyticsExcluded") AND t."appliedAt" IS NOT NULL
), outcomes AS (
  SELECT t.digest, min(p."createdAt") AS created,
    bool_or(p.status='scheduled') AS pending,
    min(p."publishedAt") FILTER (WHERE p.status='published') AS published
  FROM receipts t LEFT JOIN preview_post l USING (digest)
  LEFT JOIN post p ON p.id=l."postId" AND p."userId"=t."userId"
  GROUP BY t.digest
)
SELECT week,platform,source,origin,arm,placement,count(*) AS applied,
  count("connectingAt") AS setup_started,count("returnedAt") AS setup_returned,
  count("cancelledAt") AS setup_cancelled,count(created) AS saved_posts,
  count(*) FILTER (WHERE pending) AS pending_schedules,
  count(published) AS published_transfers,
  count(DISTINCT "userId") FILTER (WHERE first_publication=published) AS first_publishers,
  count(*) FILTER (WHERE mature) AS mature_transfers,
  count(*) FILTER (WHERE mature AND published >= "appliedAt" AND published < "appliedAt"+interval '7 days') AS published_7d,
  count(DISTINCT "userId") FILTER (WHERE mature AND first_publication=published
    AND published >= "appliedAt" AND published < "appliedAt"+interval '7 days') AS first_publishers_7d
FROM receipts JOIN outcomes USING (digest)
GROUP BY week,platform,source,origin,arm,placement ORDER BY week DESC,platform,source,origin,arm,placement;
