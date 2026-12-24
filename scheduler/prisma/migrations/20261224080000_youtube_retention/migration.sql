-- Account FKs already cascade tokens, metrics, inbox activity and schedules.
-- Provider receipts, editor caches and team snapshots are not foreign keys.
CREATE FUNCTION purge_youtube_connection(channel_id text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM publish_checkpoint WHERE "accountId" = channel_id;
  DELETE FROM publish_attempt WHERE "accountId" = channel_id;
  UPDATE user_publishing_preferences
    SET "defaultAccountIds" = array_remove("defaultAccountIds", channel_id)
    WHERE channel_id = ANY("defaultAccountIds");

  -- Keep the author's post, media and other destinations. Aggregate errors may
  -- embed API responses and cannot be attributed reliably to one destination.
  UPDATE post SET
    "accountResults" = NULLIF("accountResults", 'null'::jsonb) - channel_id,
    "repostResults" = NULLIF("repostResults", 'null'::jsonb) - channel_id,
    "firstCommentResults" = NULLIF("firstCommentResults", 'null'::jsonb) - channel_id,
    "threadResults" = NULLIF("threadResults", 'null'::jsonb) - channel_id,
    "accountOptions" = NULLIF("accountOptions", 'null'::jsonb) - channel_id,
    "accountOverrides" = NULLIF("accountOverrides", 'null'::jsonb) - channel_id,
    "errorMessage" = NULL, "errorDetails" = NULL,
    "repostErrorMessage" = NULL, "repostErrorDetails" = NULL,
    "firstCommentErrorMessage" = NULL, "firstCommentErrorDetails" = NULL,
    "updatedAt" = clock_timestamp()
  WHERE "accountResults" ? channel_id OR "repostResults" ? channel_id
     OR "firstCommentResults" ? channel_id OR "threadResults" ? channel_id
     OR "accountOptions" ? channel_id OR "accountOverrides" ? channel_id
     OR "errorDetails"->'failedPlatforms' @> jsonb_build_array(jsonb_build_object('accountId', channel_id))
     OR id IN (SELECT "B" FROM "_ConnectedAccountToPost" WHERE "A" = channel_id);

  UPDATE post_editor_session SET "commitResult" = NULL, proposal = NULL
  WHERE payload->'accountIds' ? channel_id OR proposal->'patch'->'accountIds' ? channel_id
     OR "commitResult"->'editor'->'content'->'accountIds' ? channel_id;

  -- Clear the copied channel identity while preserving authored variants.
  UPDATE "TeamPost" t SET variants = (
    SELECT jsonb_agg(CASE WHEN v->>'accountId' = channel_id THEN v - 'destination' ELSE v END ORDER BY n)
    FROM jsonb_array_elements(t.variants) WITH ORDINALITY AS a(v,n)
  ) WHERE variants @> jsonb_build_array(jsonb_build_object('accountId', channel_id));
  UPDATE "TeamReview" r SET snapshot = jsonb_set(snapshot, '{variants}', (
    SELECT jsonb_agg(CASE WHEN v->>'accountId' = channel_id THEN v - 'destination' ELSE v END ORDER BY n)
    FROM jsonb_array_elements(r.snapshot->'variants') WITH ORDINALITY AS a(v,n)
  )) WHERE snapshot->'variants' @> jsonb_build_array(jsonb_build_object('accountId', channel_id));
END $$;

CREATE FUNCTION on_youtube_disconnect() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM purge_youtube_connection(OLD.id);
  RETURN OLD;
END $$;
CREATE TRIGGER youtube_disconnect BEFORE DELETE ON connected_account
  FOR EACH ROW WHEN (OLD.platform = 'youtube') EXECUTE FUNCTION on_youtube_disconnect();

-- Remove receipts left by channels disconnected before this release.
DO $$
DECLARE channel_id text;
BEGIN
  FOR channel_id IN
    SELECT DISTINCT key FROM post p CROSS JOIN LATERAL
      jsonb_each(COALESCE(NULLIF(p."accountResults",'null'::jsonb),'{}'::jsonb) ||
                 COALESCE(NULLIF(p."firstCommentResults",'null'::jsonb),'{}'::jsonb) ||
                 COALESCE(NULLIF(p."repostResults",'null'::jsonb),'{}'::jsonb)) entry
    WHERE value->>'platform' = 'youtube'
    UNION SELECT "accountId" FROM publish_attempt WHERE platform = 'youtube'
    UNION SELECT v->>'accountId' FROM "TeamPost", jsonb_array_elements(variants) v WHERE v->>'platform' = 'youtube'
    UNION SELECT v->>'accountId' FROM "TeamReview", jsonb_array_elements(snapshot->'variants') v WHERE v->>'platform' = 'youtube'
  LOOP
    IF channel_id <> '' AND NOT EXISTS (SELECT 1 FROM connected_account WHERE id = channel_id) THEN
      PERFORM purge_youtube_connection(channel_id);
    END IF;
  END LOOP;
END $$;
