ALTER TABLE "post" ADD COLUMN "repeatRule" JSONB;
ALTER TABLE "TeamPost" ADD COLUMN "repeatRule" JSONB;
CREATE INDEX "post_pending_repeats" ON "post" ("updatedAt") WHERE "repeatRule" IS NOT NULL AND status = 'published';
