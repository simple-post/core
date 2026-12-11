-- AlterEnum
ALTER TYPE "Feature" ADD VALUE 'FEED';

-- CreateTable
CREATE TABLE "feed_item" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "nativeId" TEXT,
    "nativeUrl" TEXT,
    "publishedAt" TIMESTAMP(3) NOT NULL,
    "content" JSONB NOT NULL,
    "providerData" JSONB,
    "seenAt" TIMESTAMP(3),
    "liked" BOOLEAN NOT NULL DEFAULT false,
    "likeStatus" TEXT,
    "likeAttemptAt" TIMESTAMP(3),
    "likeError" TEXT,
    "likeAccountId" TEXT,
    "replyBody" TEXT,
    "replyStatus" TEXT,
    "replyAttemptAt" TIMESTAMP(3),
    "replyError" TEXT,
    "replyNativeUrl" TEXT,
    "replyAccountId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "feed_item_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "feed_item_userId_seenAt_publishedAt_id_idx" ON "feed_item"("userId", "seenAt", "publishedAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "feed_item_userId_dedupeKey_key" ON "feed_item"("userId", "dedupeKey");

-- AddForeignKey
ALTER TABLE "feed_item" ADD CONSTRAINT "feed_item_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

