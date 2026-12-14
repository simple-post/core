-- In-app feedback prompts and What's New reading state
ALTER TABLE "user" ADD COLUMN     "agentWhatsNewSeenAt" TIMESTAMP(3),
ADD COLUMN     "lastFeedbackPromptAt" TIMESTAMP(3),
ADD COLUMN     "whatsNewSeenAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "feedback" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "promptKey" TEXT,
    "rating" TEXT,
    "category" TEXT,
    "issues" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "comment" TEXT,
    "context" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "feedback_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "feedback_prompt_state" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "promptKey" TEXT NOT NULL,
    "shownCount" INTEGER NOT NULL DEFAULT 0,
    "lastShownAt" TIMESTAMP(3),
    "answeredAt" TIMESTAMP(3),
    "dismissedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "feedback_prompt_state_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "feedback_userId_createdAt_idx" ON "feedback"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "feedback_promptKey_createdAt_idx" ON "feedback"("promptKey", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "feedback_prompt_state_userId_promptKey_key" ON "feedback_prompt_state"("userId", "promptKey");

-- AddForeignKey
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "feedback_prompt_state" ADD CONSTRAINT "feedback_prompt_state_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
