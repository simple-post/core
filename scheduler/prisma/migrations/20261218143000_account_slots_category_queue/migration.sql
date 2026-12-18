-- Slots are per connected account, not per platform. The platform column
-- was added in the unreleased scheduling migration and has no production rows
-- that need to be kept.
ALTER TABLE "posting_slot" DROP COLUMN "platform";

ALTER TABLE "posting_slot" ADD COLUMN "accountId" TEXT;

CREATE INDEX "posting_slot_accountId_idx" ON "posting_slot"("accountId");

ALTER TABLE "posting_slot" ADD CONSTRAINT "posting_slot_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "connected_account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A paused category holds its scheduled posts. Shuffle picks a random upcoming
-- slot instead of the soonest one.
ALTER TABLE "post_category" ADD COLUMN "paused" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "shuffle" BOOLEAN NOT NULL DEFAULT false;
