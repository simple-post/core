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
        AND "importedNativeId" IN (SELECT native_delivery_ids(NEW."accountResults" -> account_id,NEW."threadResults" -> account_id));
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;
CREATE TRIGGER reconcile_native_delivery_after_publish AFTER INSERT OR UPDATE OF "accountResults","threadResults" ON "post"
  FOR EACH ROW WHEN (NEW."importedNativeAccountId" IS NULL AND jsonb_typeof(NEW."accountResults")='object')
  EXECUTE FUNCTION reconcile_native_delivery();
