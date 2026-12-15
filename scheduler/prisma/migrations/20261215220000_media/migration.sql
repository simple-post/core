ALTER TYPE "Feature" ADD VALUE IF NOT EXISTS 'MEDIA';
ALTER TABLE "user" ADD COLUMN "mediaOwnerId" TEXT;
CREATE UNIQUE INDEX "user_mediaOwnerId_key" ON "user" ("mediaOwnerId");
ALTER TABLE "partner_connection" ADD COLUMN "shareMedia" BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE "media_source" (
 "urlHash" TEXT PRIMARY KEY, "assetId" TEXT NOT NULL,
 "userId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "media_source_userId_assetId_idx" ON "media_source" ("userId","assetId");
