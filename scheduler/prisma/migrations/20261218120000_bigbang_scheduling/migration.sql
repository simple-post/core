-- DropIndex
DROP INDEX "posting_slot_userId_time_key";

-- AlterTable
ALTER TABLE "posting_slot" ADD COLUMN     "categoryId" TEXT,
ADD COLUMN     "platform" TEXT,
ADD COLUMN     "workspaceId" TEXT;

-- AlterTable
ALTER TABLE "post" ADD COLUMN     "categoryId" TEXT;

-- CreateTable
CREATE TABLE "post_category" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT,
    "name" TEXT NOT NULL,
    "color" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "post_category_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "post_account_schedule" (
    "postId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "scheduledFor" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "post_account_schedule_pkey" PRIMARY KEY ("postId","accountId")
);

-- CreateIndex
CREATE INDEX "post_category_userId_workspaceId_idx" ON "post_category"("userId", "workspaceId");

-- CreateIndex
CREATE INDEX "post_category_workspaceId_idx" ON "post_category"("workspaceId");

-- CreateIndex
CREATE INDEX "post_account_schedule_scheduledFor_idx" ON "post_account_schedule"("scheduledFor");

-- CreateIndex
CREATE INDEX "posting_slot_userId_workspaceId_idx" ON "posting_slot"("userId", "workspaceId");

-- CreateIndex
CREATE INDEX "posting_slot_workspaceId_idx" ON "posting_slot"("workspaceId");

-- CreateIndex
CREATE INDEX "posting_slot_categoryId_idx" ON "posting_slot"("categoryId");

-- CreateIndex
CREATE INDEX "post_userId_categoryId_idx" ON "post"("userId", "categoryId");

-- AddForeignKey
ALTER TABLE "posting_slot" ADD CONSTRAINT "posting_slot_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "TeamWorkspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "posting_slot" ADD CONSTRAINT "posting_slot_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "post_category"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_category" ADD CONSTRAINT "post_category_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_category" ADD CONSTRAINT "post_category_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "TeamWorkspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_account_schedule" ADD CONSTRAINT "post_account_schedule_postId_fkey" FOREIGN KEY ("postId") REFERENCES "post"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_account_schedule" ADD CONSTRAINT "post_account_schedule_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "connected_account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post" ADD CONSTRAINT "post_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "post_category"("id") ON DELETE SET NULL ON UPDATE CASCADE;

