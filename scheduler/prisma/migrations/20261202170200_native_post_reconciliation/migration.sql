-- A provider may deliver a webhook before the publishing worker saves the result.
-- The advisory lock also covers the importer's existing-result check and insert.
CREATE FUNCTION reconcile_native_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE account_id TEXT;
BEGIN
  FOR account_id IN SELECT jsonb_object_keys(NEW."accountResults") ORDER BY 1 LOOP
    IF EXISTS (SELECT 1 FROM "native_post_import" WHERE "accountId"=account_id)
       OR EXISTS (SELECT 1 FROM "post" WHERE "importedNativeAccountId"=account_id) THEN
      PERFORM pg_advisory_xact_lock(hashtextextended('native-post:' || account_id,0));
      DELETE FROM "post" WHERE "importedNativeAccountId"=account_id AND "userId"=NEW."userId"
        AND EXISTS (SELECT 1 FROM native_delivery_ids(NEW."accountResults" -> account_id,NEW."threadResults" -> account_id,NEW."firstCommentResults" -> account_id) AS delivery(id)
          WHERE delivery.id="importedNativeId" OR delivery.id=("accountResults" -> account_id -> 'platformData' ->> 'videoId'));
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;
CREATE TRIGGER reconcile_native_delivery_after_publish AFTER INSERT OR UPDATE OF "accountResults","threadResults","firstCommentResults" ON "post"
  FOR EACH ROW WHEN (NEW."importedNativeAccountId" IS NULL AND jsonb_typeof(NEW."accountResults")='object')
  EXECUTE FUNCTION reconcile_native_delivery();

-- TikTok can return a publishing receipt before the public video ID exists.
-- If analytics resolves that receipt after import, keep the canonical delivery.
CREATE FUNCTION reconcile_native_analytics_id() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "post" WHERE id=NEW."postId" AND "userId"=NEW."userId" AND "importedNativeAccountId" IS NULL)
     AND (EXISTS (SELECT 1 FROM "native_post_import" WHERE "accountId"=NEW."accountId")
       OR EXISTS (SELECT 1 FROM "post" WHERE "importedNativeAccountId"=NEW."accountId")) THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('native-post:' || NEW."accountId",0));
    DELETE FROM "post" WHERE "importedNativeAccountId"=NEW."accountId" AND "userId"=NEW."userId" AND "importedNativeId"=NEW."platformPostId";
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER reconcile_native_analytics_id_after_resolution AFTER INSERT OR UPDATE OF "platformPostId" ON "post_analytics"
  FOR EACH ROW WHEN (NEW.platform='tiktok') EXECUTE FUNCTION reconcile_native_analytics_id();
