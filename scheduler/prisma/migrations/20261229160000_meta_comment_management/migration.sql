ALTER TABLE "social_activity_item" ADD COLUMN "moderation" TEXT;

CREATE TABLE "page_comment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "accountId" TEXT NOT NULL REFERENCES "connected_account"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "postId" TEXT NOT NULL REFERENCES "post"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "key" TEXT NOT NULL,
    "nativeId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "page_comment_accountId_key_key" ON "page_comment"("accountId", "key");
CREATE INDEX "page_comment_accountId_postId_createdAt_idx" ON "page_comment"("accountId", "postId", "createdAt");
