ALTER TABLE "social_activity_item" ALTER COLUMN "postId" DROP NOT NULL;
CREATE TABLE "social_mention_sync" (
    "accountId" TEXT NOT NULL REFERENCES "connected_account"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "stream" TEXT NOT NULL,
    "head" TEXT,
    "pendingHead" TEXT,
    "cursor" TEXT,
    "nextAttemptAt" TIMESTAMP(3),
    "claim" TEXT,
    "managedInstagramId" TEXT,
    PRIMARY KEY ("accountId", "stream")
);
CREATE INDEX "social_mention_sync_managedInstagramId_idx" ON "social_mention_sync"("managedInstagramId");
