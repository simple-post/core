ALTER TABLE "native_post_import" ADD COLUMN "lastAutomaticAttemptAt" TIMESTAMP(3);
UPDATE "native_post_import" SET "lastAutomaticAttemptAt" = "startedAt" WHERE "startedAt" IS NOT NULL;
-- Check the current plan within the fastest supported interval after rollout.
UPDATE "native_post_import" SET "nextCheckAt" = LEAST("nextCheckAt", (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') + interval '6 hours')
WHERE "nextCheckAt" IS NOT NULL;
