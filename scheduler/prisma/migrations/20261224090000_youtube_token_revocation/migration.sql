-- Google must be told when a YouTube connection is removed. Queue the encrypted
-- token in the same transaction, so every removal path (disconnect, workspace
-- deletion, account deletion) is covered and a failed call can be retried.
CREATE TABLE "youtube_token_revocation" (
  "accountId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "channelId" TEXT NOT NULL,
  "token" TEXT NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "youtube_token_revocation_pkey" PRIMARY KEY ("accountId")
);
CREATE INDEX "youtube_token_revocation_nextAttemptAt_idx" ON "youtube_token_revocation"("nextAttemptAt");

CREATE OR REPLACE FUNCTION on_youtube_disconnect() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM purge_youtube_connection(OLD.id);
  -- Prisma stores UTC in timestamp columns, whatever the session time zone is.
  INSERT INTO "youtube_token_revocation" ("accountId", "userId", "channelId", "token", "createdAt", "nextAttemptAt")
  VALUES (OLD.id, OLD."userId", OLD."platformAccountId", COALESCE(OLD."refreshToken", OLD."accessToken"),
          timezone('UTC', now()), timezone('UTC', now()))
  ON CONFLICT ("accountId") DO NOTHING;
  RETURN OLD;
END $$;
