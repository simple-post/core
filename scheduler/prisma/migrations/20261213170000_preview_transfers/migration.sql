-- Internal first-party receipts only. Store a digest, never the browser token or draft.
CREATE TABLE preview_transfer (
  digest TEXT PRIMARY KEY,
  "userId" TEXT REFERENCES "user"(id) ON DELETE CASCADE,
  platform TEXT NOT NULL, source TEXT NOT NULL, origin TEXT NOT NULL, arm TEXT NOT NULL, placement TEXT NOT NULL,
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "savedAt" TIMESTAMP(3), "failedAt" TIMESTAMP(3), "retrievedAt" TIMESTAMP(3),
  "appliedAt" TIMESTAMP(3), "connectingAt" TIMESTAMP(3), "returnedAt" TIMESTAMP(3), "cancelledAt" TIMESTAMP(3)
);
CREATE INDEX "preview_transfer_receivedAt_idx" ON preview_transfer("receivedAt");
CREATE INDEX "preview_transfer_userId_idx" ON preview_transfer("userId");
CREATE TABLE preview_post (
  "postId" TEXT PRIMARY KEY REFERENCES post(id) ON DELETE CASCADE,
  digest TEXT NOT NULL REFERENCES preview_transfer(digest) ON DELETE CASCADE
);
CREATE INDEX preview_post_digest_idx ON preview_post(digest);
