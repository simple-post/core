-- Grant the team workspace beta to one workspace owner, identified by a verified email.
-- Run once per owner; owners are independent, so granting a second team leaves the first untouched.
-- People the owner invites get access through the workspace and need no row of their own.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT set_config('simplepost.pilot_email', :'pilot_email', true) IS NOT NULL AS email_supplied;
DO $$
DECLARE
  owner_id text;
BEGIN
  SELECT id INTO STRICT owner_id FROM "user"
    WHERE lower(email) = lower(current_setting('simplepost.pilot_email')) AND "emailVerified"
    FOR SHARE;
  INSERT INTO user_feature ("userId", feature) VALUES (owner_id, 'TEAM_WORKSPACES')
    ON CONFLICT ("userId", feature) DO NOTHING;
END $$;
SELECT count(*) AS granted_workspace_owners FROM user_feature WHERE feature = 'TEAM_WORKSPACES';
COMMIT;
