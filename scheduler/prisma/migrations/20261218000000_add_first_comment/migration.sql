-- AlterEnum
ALTER TYPE "Feature" ADD VALUE IF NOT EXISTS 'BIGBANG';

-- AlterTable
ALTER TABLE "post"
ADD COLUMN "firstCommentEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "firstCommentText" TEXT,
ADD COLUMN "firstCommentDelayMinutes" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "firstCommentDueAt" TIMESTAMP(3),
ADD COLUMN "firstCommentStatus" TEXT NOT NULL DEFAULT 'not_applicable',
ADD COLUMN "firstCommentedAt" TIMESTAMP(3),
ADD COLUMN "firstCommentResults" JSONB,
ADD COLUMN "firstCommentErrorMessage" TEXT,
ADD COLUMN "firstCommentErrorDetails" JSONB;

-- CreateIndex
CREATE INDEX "post_firstCommentStatus_firstCommentDueAt_idx" ON "post"("firstCommentStatus", "firstCommentDueAt");
