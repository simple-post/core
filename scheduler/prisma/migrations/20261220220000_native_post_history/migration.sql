ALTER TABLE "post" ADD COLUMN "importedNativeId" TEXT,
  ADD COLUMN "importedNativeAccountId" TEXT REFERENCES "connected_account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE TABLE "native_post_import" (
  "accountId" TEXT PRIMARY KEY REFERENCES "connected_account"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "enabledAt" TIMESTAMP(3), "nextCheckAt" TIMESTAMP(3), "secretHash" TEXT, "lastError" TEXT,
  "cursor" TEXT, "since" TIMESTAMP(3), "startedAt" TIMESTAMP(3), "completedAt" TIMESTAMP(3),
  "lease" TEXT, "leaseUntil" TIMESTAMP(3)
);
CREATE INDEX "native_post_import_nextCheckAt_idx" ON "native_post_import"("nextCheckAt");
CREATE TABLE "native_read_reservation" (
  "id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "quantity" INTEGER NOT NULL
);
CREATE INDEX "native_read_reservation_userId_createdAt_idx" ON "native_read_reservation"("userId","createdAt");

-- Both the importer and the publisher reconciliation use these native identifiers.
CREATE FUNCTION native_delivery_ids(result JSONB, thread JSONB, first_comment JSONB DEFAULT NULL) RETURNS SETOF TEXT
LANGUAGE SQL IMMUTABLE AS $$
  SELECT result ->> 'postId'
  UNION ALL SELECT first_comment ->> 'postId'
  UNION ALL SELECT first_comment -> 'platformData' ->> 'uri'
  UNION ALL SELECT result -> 'platformData' ->> 'uri'
  UNION ALL SELECT item ->> 'postId' FROM jsonb_array_elements(CASE WHEN jsonb_typeof(thread)='array' THEN thread ELSE '[]'::jsonb END) AS item
  UNION ALL SELECT item ->> 'postId' FROM jsonb_array_elements(CASE WHEN jsonb_typeof(result -> 'placementResults')='array' THEN result -> 'placementResults' ELSE '[]'::jsonb END) AS item
$$;
