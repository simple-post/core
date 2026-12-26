CREATE TABLE "post_note" (
  "id" TEXT PRIMARY KEY,
  "postId" TEXT REFERENCES "post"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "teamPostId" TEXT REFERENCES "TeamPost"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "body" TEXT NOT NULL,
  "version" TEXT NOT NULL,
  CONSTRAINT "post_note_parent" CHECK (num_nonnulls("postId", "teamPostId") = 1)
);
CREATE UNIQUE INDEX "post_note_postId_key" ON "post_note"("postId");
CREATE UNIQUE INDEX "post_note_teamPostId_key" ON "post_note"("teamPostId");
