CREATE TABLE "WorkspaceLibrary" (
  "subject" TEXT PRIMARY KEY,
  "workspaceId" TEXT REFERENCES "TeamWorkspace"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "touchedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "WorkspaceLibrary_workspaceId_key" ON "WorkspaceLibrary"("workspaceId");
CREATE TABLE "SeriesAlbum" (
  "albumId" TEXT PRIMARY KEY,
  "userId" TEXT REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "workspaceId" TEXT REFERENCES "TeamWorkspace"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "settings" JSONB NOT NULL,
  CHECK (("userId" IS NULL) <> ("workspaceId" IS NULL))
);
CREATE INDEX "SeriesAlbum_workspaceId_idx" ON "SeriesAlbum"("workspaceId");
CREATE INDEX "SeriesAlbum_userId_idx" ON "SeriesAlbum"("userId");
