BEGIN;

ALTER TABLE "social_activity_item" ADD COLUMN "isOwnActivity" BOOLEAN NOT NULL DEFAULT false;

-- Mark cached replies whose native IDs are already confirmed by a send receipt.
UPDATE "social_activity_item" AS item
SET "isOwnActivity" = true
FROM "social_activity_reply" AS receipt
WHERE item."userId" = receipt."userId"
  AND item."accountId" = receipt."accountId"
  AND item."nativeId" = receipt."nativeReplyId"
  AND item."platform" IN ('instagram', 'facebook')
  AND receipt."status" = 'sent';

COMMIT;
