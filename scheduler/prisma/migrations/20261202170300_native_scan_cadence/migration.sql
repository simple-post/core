ALTER TABLE "native_post_import" ADD COLUMN "resumeScheduleAt" TIMESTAMP(3);

-- Keep frequency limits through disconnects, workspace moves and tracking toggles.
CREATE TABLE "native_scan_clock" (
  "userId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "key" TEXT NOT NULL,
  "attemptedAt" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("userId", "key")
);

-- Preserve the latest known scan of existing connections, including legacy X aliases.
INSERT INTO "native_scan_clock" ("userId", "key", "attemptedAt")
SELECT a."userId", 'scheduled:' || CASE WHEN a.platform = 'twitter' THEN 'x' ELSE a.platform END || ':' || a."platformAccountId",
       MAX(i."startedAt" + CASE WHEN a.platform IN ('twitter', 'x') THEN interval '30 seconds' ELSE interval '0 seconds' END)
FROM "native_post_import" i JOIN "connected_account" a ON a.id = i."accountId"
WHERE i."startedAt" IS NOT NULL AND a.platform <> 'telegram'
GROUP BY 1, 2;
