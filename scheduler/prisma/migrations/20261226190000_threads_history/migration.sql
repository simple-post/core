CREATE TABLE "detached_threads_delivery" (
    "postId" TEXT NOT NULL REFERENCES "post"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "accountId" TEXT NOT NULL,
    "identityKey" TEXT NOT NULL,
    PRIMARY KEY ("postId", "accountId")
);
CREATE INDEX "detached_threads_delivery_identityKey_idx" ON "detached_threads_delivery" ("identityKey");
