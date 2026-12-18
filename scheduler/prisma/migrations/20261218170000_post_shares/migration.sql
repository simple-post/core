CREATE TABLE "PostShare" (
  "id" TEXT PRIMARY KEY,
  "token" TEXT NOT NULL,
  "fixedKey" TEXT,
  "creatorId" TEXT NOT NULL,
  "postId" TEXT REFERENCES "post"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "teamPostId" TEXT REFERENCES "TeamPost"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "name" TEXT,
  "permission" TEXT NOT NULL,
  CHECK (num_nonnulls("postId", "teamPostId") = 1),
  CHECK (("fixedKey" IS NOT NULL AND "name" IS NULL AND "permission" = 'view')
    OR ("fixedKey" IS NULL AND "teamPostId" IS NOT NULL AND "name" IS NOT NULL
      AND "permission" IN ('view', 'comment', 'approve')))
);
CREATE UNIQUE INDEX "PostShare_token_key" ON "PostShare"("token");
CREATE UNIQUE INDEX "PostShare_fixedKey_key" ON "PostShare"("fixedKey");
CREATE INDEX "PostShare_teamPostId_idx" ON "PostShare"("teamPostId");
