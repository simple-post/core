ALTER TABLE "TeamFile" ADD COLUMN "size" INTEGER;

CREATE TABLE "TeamFileChunk" (
    "fileId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "bytes" BYTEA NOT NULL,
    CONSTRAINT "TeamFileChunk_pkey" PRIMARY KEY ("fileId", "number"),
    CONSTRAINT "TeamFileChunk_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "TeamFile"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

ALTER TABLE "TeamPost" ADD COLUMN "quotePostId" TEXT, ADD COLUMN "repost" JSONB;
