CREATE TABLE "photo_video_project" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "project" JSONB NOT NULL,
    "assets" JSONB NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "output" JSONB,
    "renderState" TEXT NOT NULL DEFAULT 'draft',
    "renderAttempts" INTEGER NOT NULL DEFAULT 0,
    "leaseUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "photo_video_project_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "photo_video_project_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "photo_video_project_userId_requestKey_key" ON "photo_video_project"("userId", "requestKey");
CREATE INDEX "photo_video_project_userId_expiresAt_idx" ON "photo_video_project"("userId", "expiresAt");
CREATE INDEX "photo_video_project_renderState_leaseUntil_idx" ON "photo_video_project"("renderState", "leaseUntil");
CREATE INDEX "photo_video_project_expiresAt_idx" ON "photo_video_project"("expiresAt");
