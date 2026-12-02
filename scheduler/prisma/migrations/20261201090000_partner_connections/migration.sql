CREATE TABLE "partner_connection" (
  "id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "partner" TEXT NOT NULL, "peerUserId" TEXT NOT NULL, "peerEmail" TEXT NOT NULL,
  "phase" TEXT NOT NULL CHECK ("phase" IN ('outgoing','incoming','confirming','active','revoking','closed')),
  "expiresAt" TIMESTAMP(3) NOT NULL, "stagedKey" TEXT, "remoteKey" TEXT,
  "issuedKeyId" TEXT REFERENCES "api_key"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "partner_connection_issuedKeyId_key" ON "partner_connection"("issuedKeyId");
CREATE INDEX "partner_connection_userId_partner_idx" ON "partner_connection"("userId","partner");
-- Closed IDs are retained so a delayed exchange can never reopen a disconnected pair.
CREATE UNIQUE INDEX "partner_connection_one_open" ON "partner_connection"("userId","partner") WHERE "phase" <> 'closed';
