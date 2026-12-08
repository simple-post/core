-- Billed X reads are reserved in their own column, separate from the work lease.
ALTER TABLE "post_analytics" ADD COLUMN "xReadReservedAt" TIMESTAMP(3);

CREATE INDEX "post_analytics_userId_xReadReservedAt_idx" ON "post_analytics"("userId", "xReadReservedAt");

-- Reads already billed today keep counting against today's budget.
UPDATE "post_analytics"
SET "xReadReservedAt" = "fetchedAt"
WHERE "platform" = 'x'
  AND "fetchedAt" >= date_trunc('day', timezone('UTC', now()))
  AND "status" NOT IN ('credentials_error', 'missing_permission', 'unsupported');
