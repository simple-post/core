ALTER TABLE "media_source" ADD COLUMN "additionalAssetIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
CREATE TABLE "media_series" (
 "id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "name" TEXT NOT NULL, "requestKey" TEXT NOT NULL, "workspaceId" TEXT REFERENCES "TeamWorkspace"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "config" JSONB NOT NULL, "queue" JSONB NOT NULL, "used" TEXT[] DEFAULT ARRAY[]::TEXT[],
 "status" TEXT NOT NULL DEFAULT 'active', "nextAt" TIMESTAMP(3) NOT NULL,
 "lastSlot" TIMESTAMP(3), "claim" TEXT, "error" TEXT,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "media_series_userId_requestKey_key" ON "media_series"("userId","requestKey");
CREATE INDEX "media_series_workspaceId_idx" ON "media_series"("workspaceId");
CREATE INDEX "media_series_status_nextAt_idx" ON "media_series"("status","nextAt");
CREATE TABLE "media_series_output" (
 "id" TEXT PRIMARY KEY, "seriesId" TEXT NOT NULL REFERENCES "media_series"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "postId" TEXT NOT NULL, "slot" TIMESTAMP(3) NOT NULL, "assetIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
 "fileIds" TEXT[] DEFAULT ARRAY[]::TEXT[], "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "media_series_output_seriesId_idx" ON "media_series_output"("seriesId");
CREATE TABLE "media_caption_request" (
 "id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "count" INTEGER NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "media_caption_request_userId_createdAt_idx" ON "media_caption_request"("userId","createdAt");
