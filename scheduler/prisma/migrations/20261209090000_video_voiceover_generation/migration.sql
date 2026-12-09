CREATE TABLE "video_voiceover_generation" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "projectId" TEXT,
    "url" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "video_voiceover_generation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "video_voiceover_generation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "video_voiceover_generation_userId_createdAt_idx" ON "video_voiceover_generation"("userId", "createdAt");
