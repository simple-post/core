ALTER TABLE "social_mention_sync" ADD COLUMN "drainPages" INTEGER NOT NULL DEFAULT 0;
CREATE TABLE "instagram_mention_delivery" (
    "id" TEXT PRIMARY KEY,
    "accountId" TEXT NOT NULL REFERENCES "connected_account"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "instagramId" TEXT NOT NULL,
    "mediaId" TEXT NOT NULL,
    "commentId" TEXT NOT NULL DEFAULT '',
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT
);
CREATE UNIQUE INDEX "instagram_mention_delivery_native_key"
ON "instagram_mention_delivery"("accountId", "instagramId", "mediaId", "commentId");
CREATE INDEX "instagram_mention_delivery_nextAttemptAt_idx" ON "instagram_mention_delivery"("nextAttemptAt");
