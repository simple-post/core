-- CreateTable
CREATE TABLE "instagram_reply_rule" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "mediaId" TEXT NOT NULL,
    "keyword" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "instagram_reply_rule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "instagram_unsend" (
    "digest" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "instagram_unsend_pkey" PRIMARY KEY ("digest")
);

-- CreateIndex
CREATE INDEX "instagram_reply_rule_mediaId_expiresAt_idx" ON "instagram_reply_rule"("mediaId", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "instagram_reply_rule_accountId_postId_key" ON "instagram_reply_rule"("accountId", "postId");

-- CreateIndex
CREATE INDEX "instagram_unsend_expiresAt_idx" ON "instagram_unsend"("expiresAt");

-- AddForeignKey
ALTER TABLE "instagram_reply_rule" ADD CONSTRAINT "instagram_reply_rule_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "connected_account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "instagram_reply_rule" ADD CONSTRAINT "instagram_reply_rule_postId_fkey" FOREIGN KEY ("postId") REFERENCES "post"("id") ON DELETE CASCADE ON UPDATE CASCADE;
