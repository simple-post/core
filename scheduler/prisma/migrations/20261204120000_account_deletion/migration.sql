CREATE TABLE "account_deletion_request" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "recipient" TEXT,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "leaseUntil" TIMESTAMP(3),
    "leaseToken" TEXT,
    "purgedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "account_deletion_request_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "account_deletion_request_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "account_deletion_request_userId_key" ON "account_deletion_request"("userId");
CREATE INDEX "account_deletion_request_completedAt_requestedAt_idx" ON "account_deletion_request"("completedAt", "requestedAt");
