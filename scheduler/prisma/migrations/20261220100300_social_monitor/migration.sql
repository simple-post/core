-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "Feature" ADD VALUE 'SOCIAL_MONITOR_THREADS';
ALTER TYPE "Feature" ADD VALUE 'SOCIAL_MONITOR_INSTAGRAM';
ALTER TYPE "Feature" ADD VALUE 'SOCIAL_MONITOR_BLUESKY';
ALTER TYPE "Feature" ADD VALUE 'SOCIAL_MONITOR_YOUTUBE';
ALTER TYPE "Feature" ADD VALUE 'SOCIAL_MONITOR_X';
ALTER TYPE "Feature" ADD VALUE 'SOCIAL_MONITOR_FOREM';

-- CreateTable
CREATE TABLE "social_monitor" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "query" TEXT NOT NULL,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "top" BOOLEAN NOT NULL DEFAULT false,
    "intervalMinutes" INTEGER NOT NULL DEFAULT 60,
    "nextCheckAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastCheckedAt" TIMESTAMP(3),
    "lastError" TEXT,

    CONSTRAINT "social_monitor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_discovery" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "nativeId" TEXT NOT NULL,
    "queries" TEXT[],
    "author" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "target" JSONB,
    "publishedAt" TIMESTAMP(3) NOT NULL,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "seen" BOOLEAN NOT NULL DEFAULT false,
    "dismissed" BOOLEAN NOT NULL DEFAULT false,
    "replyStatus" TEXT,
    "replyBody" TEXT,

    CONSTRAINT "social_discovery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_search_window" (
    "key" TEXT NOT NULL,
    "bucket" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "social_search_window_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "social_monitor_paused_nextCheckAt_idx" ON "social_monitor"("paused", "nextCheckAt");

-- CreateIndex
CREATE UNIQUE INDEX "social_monitor_accountId_query_key" ON "social_monitor"("accountId", "query");

-- CreateIndex
CREATE INDEX "social_discovery_lastSeenAt_idx" ON "social_discovery"("lastSeenAt");
CREATE INDEX "social_discovery_accountId_publishedAt_idx" ON "social_discovery"("accountId", "publishedAt");

-- CreateIndex
CREATE UNIQUE INDEX "social_discovery_accountId_nativeId_key" ON "social_discovery"("accountId", "nativeId");

-- CreateIndex
CREATE INDEX "social_search_window_bucket_expiresAt_idx" ON "social_search_window"("bucket", "expiresAt");

-- AddForeignKey
ALTER TABLE "social_monitor" ADD CONSTRAINT "social_monitor_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "connected_account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_discovery" ADD CONSTRAINT "social_discovery_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "connected_account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
