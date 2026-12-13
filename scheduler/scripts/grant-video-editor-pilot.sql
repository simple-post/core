\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT set_config('simplepost.pilot_email', :'pilot_email', true) IS NOT NULL AS email_supplied;
LOCK TABLE user_feature IN SHARE ROW EXCLUSIVE MODE;
DO $$
DECLARE
  pilot_user_id text;
BEGIN
  SELECT id INTO STRICT pilot_user_id FROM "user"
    WHERE lower(email) = lower(current_setting('simplepost.pilot_email')) AND "emailVerified"
    FOR SHARE;
  IF EXISTS (SELECT 1 FROM user_feature WHERE feature = 'VIDEO_EDITOR' AND "userId" <> pilot_user_id) THEN
    RAISE EXCEPTION 'Another account already has the video editor pilot grant';
  END IF;
  INSERT INTO user_feature ("userId", feature) VALUES (pilot_user_id, 'VIDEO_EDITOR')
    ON CONFLICT ("userId", feature) DO NOTHING;
END $$;
COMMIT;
