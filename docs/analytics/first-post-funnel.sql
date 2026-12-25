-- psql -v from=YYYY-MM-DD -v until=YYYY-MM-DD -f docs/analytics/first-post-funnel.sql
-- Read-only. New tracked accounts that signed up in [from, until), followed from signup to
-- first publish. Acquisition source, AI connection and publish interface are separate fields:
--   source            first-touch acquisition source stored at signup (unknown stays unknown)
--   signup_entrypoint web, assistant_authorize (signed up while connecting an assistant) or cli_authorize
--   ai_client         first assistant, CLI or API connection, normalized like normalizeAiClient()
--   *_interface       where the step happened: chat (assistant over MCP), web, cli or api
-- Draft, preview, schedule and publish-now steps come from post_step events and start with
-- the release that added them; earlier accounts show NULL for those steps. Publishing itself
-- comes from activation_milestone and covers every path. A web "preview" is the composer's
-- server check, which runs beside the per-network preview once accounts and text are set.
-- The temporary view lives only in this transaction, which then turns read-only and rolls back.
BEGIN;
SET LOCAL TIME ZONE 'UTC';

CREATE TEMP VIEW first_post_accounts AS
WITH accounts AS (
  SELECT u.id, u."createdAt" AS signup_at, a.data
  FROM "user" u
  CROSS JOIN LATERAL (SELECT CASE WHEN u.acquisition ~ '^\s*\{' THEN u.acquisition::jsonb ELSE '{}'::jsonb END AS data) a
  WHERE u.acquisition IS NOT NULL AND NOT u."isAdmin" AND NOT u."analyticsExcluded"
    AND u."createdAt" >= :'from'::date AND u."createdAt" < :'until'::date
), steps AS (
  SELECT DISTINCT ON ("userId", properties->>'step') "userId", properties->>'step' AS step,
         "occurredAt" AS at, properties->>'interface' AS interface
  FROM funnel_event
  WHERE kind = 'post_step' AND "userId" IN (SELECT id FROM accounts)
  ORDER BY "userId", properties->>'step', "occurredAt"
)
SELECT a.id AS user_id, a.signup_at, date_trunc('week', a.signup_at)::date AS signup_week,
       CASE lower(regexp_replace(coalesce(a.data->>'source', 'unknown'), '^www\.', ''))
         WHEN 'chatgpt.com' THEN 'chatgpt' WHEN 'chat.openai.com' THEN 'chatgpt'
         WHEN 'claude.ai' THEN 'claude' WHEN 'google.com' THEN 'google'
         WHEN 'twitter' THEN 'x' WHEN 'x.com' THEN 'x' WHEN 'twitter.com' THEN 'x' WHEN 't.co' THEN 'x'
         WHEN 'linkedin.com' THEN 'linkedin' WHEN 'lnkd.in' THEN 'linkedin'
         ELSE lower(regexp_replace(coalesce(a.data->>'source', 'unknown'), '^www\.', '')) END AS source,
       coalesce(a.data->>'campaign', '—') AS campaign,
       coalesce(a.data->>'signupEntryPoint', 'unknown') AS signup_entrypoint,
       coalesce(a.data->>'previewTool', 'none') AS preview_tool,
       m."aiConnectedAt" AS ai_connected_at,
       CASE
         WHEN m."aiClient" IS NULL THEN 'none'
         WHEN lower(m."aiClient") = 'simplepost cli' THEN 'cli'
         WHEN lower(m."aiClient") = 'simplepost api' THEN 'api'
         WHEN m."aiClient" ~* 'claude[ -]?code' THEN 'claude-code'
         WHEN m."aiClient" ~* 'chatgpt|openai' THEN 'chatgpt'
         WHEN m."aiClient" ~* 'claude|anthropic' THEN 'claude'
         WHEN m."aiClient" ~* 'cursor' THEN 'cursor'
         WHEN m."aiClient" ~* 'openclaw' THEN 'openclaw'
         WHEN m."aiClient" ~* 'gemini' THEN 'gemini-cli'
         WHEN m."aiClient" ~* 'codex' THEN 'codex'
         ELSE 'other-mcp' END AS ai_client,
       m."socialConnectedAt" AS social_connected_at, m."socialPlatform" AS social_platform,
       d.at AS first_draft_at, d.interface AS draft_interface,
       p.at AS first_preview_at, p.interface AS preview_interface,
       s.at AS first_schedule_at, s.interface AS schedule_interface,
       n.at AS first_publish_now_at, n.interface AS publish_now_interface,
       m."firstPostCreatedAt" AS first_post_saved_at,
       m."firstPostPublishedAt" AS first_published_at,
       -- The interface of the earliest schedule or publish-now request at or before the first publish.
       (SELECT x.interface FROM steps x
        WHERE x."userId" = a.id AND x.step IN ('scheduled', 'publish_requested')
          AND (m."firstPostPublishedAt" IS NULL OR x.at <= m."firstPostPublishedAt")
        ORDER BY x.at LIMIT 1) AS publish_interface,
       CASE
         WHEN m."firstPostPublishedAt" IS NOT NULL THEN '6 published'
         WHEN s.at IS NOT NULL OR n.at IS NOT NULL THEN '5 scheduled or sent, not yet published'
         WHEN p.at IS NOT NULL THEN '4 previewed'
         WHEN d.at IS NOT NULL OR m."firstPostCreatedAt" IS NOT NULL THEN '3 draft saved'
         WHEN m."socialConnectedAt" IS NOT NULL THEN '2 account connected'
         ELSE '1 signed up' END AS furthest_step
FROM accounts a
LEFT JOIN activation_milestone m ON m."userId" = a.id
LEFT JOIN steps d ON d."userId" = a.id AND d.step = 'draft_saved'
LEFT JOIN steps p ON p."userId" = a.id AND p.step = 'previewed'
LEFT JOIN steps s ON s."userId" = a.id AND s.step = 'scheduled'
LEFT JOIN steps n ON n."userId" = a.id AND n.step = 'publish_requested';
SET TRANSACTION READ ONLY;

-- 1. Where people stop: furthest step by signup week.
SELECT signup_week, furthest_step, count(*) AS accounts
FROM first_post_accounts GROUP BY 1, 2 ORDER BY 1, 2;

-- 2. Step counts after connecting an account, split by source, AI connection and publish interface.
SELECT source, signup_entrypoint, ai_client, coalesce(publish_interface, 'none') AS publish_interface,
       count(*) AS signups,
       count(social_connected_at) AS connected,
       count(*) FILTER (WHERE social_connected_at IS NOT NULL AND (first_draft_at IS NOT NULL OR first_post_saved_at IS NOT NULL)) AS connected_then_saved,
       count(*) FILTER (WHERE social_connected_at IS NOT NULL AND first_preview_at IS NOT NULL) AS connected_then_previewed,
       count(*) FILTER (WHERE social_connected_at IS NOT NULL AND (first_schedule_at IS NOT NULL OR first_publish_now_at IS NOT NULL)) AS connected_then_scheduled_or_sent,
       count(*) FILTER (WHERE social_connected_at IS NOT NULL AND first_published_at IS NOT NULL) AS connected_then_published
FROM first_post_accounts GROUP BY 1, 2, 3, 4 ORDER BY signups DESC, 1, 2, 3, 4;

-- 3. Per-account rows for picking first-post sessions to watch (ids only; look up details in the app).
SELECT user_id, signup_at, source, ai_client, social_platform, furthest_step,
       draft_interface, preview_interface, schedule_interface, publish_now_interface, publish_interface,
       first_draft_at, first_preview_at, first_schedule_at, first_publish_now_at, first_published_at
FROM first_post_accounts
WHERE social_connected_at IS NOT NULL
ORDER BY signup_at DESC;
-- 4. From the first connected account to the first post, by UTC week of connection. Compare weeks
--    before and after a change to the screen shown on return from the network. Rows are split by
--    what was true at that moment: whether the account came through an assistant's connection link
--    (it returns to the chat, not to that screen) and whether an assistant was already connected.
--    Only accounts connected at least seven days ago are counted, so weeks are comparable.
SELECT date_trunc('week', a.social_connected_at)::date AS connected_week,
       CASE WHEN r.source IS NOT NULL THEN 'assistant link' WHEN r.found THEN 'web app' ELSE 'not recorded' END AS connected_through,
       coalesce(a.ai_connected_at <= a.social_connected_at, false) AS assistant_already_connected,
       count(*) AS connected,
       count(*) FILTER (WHERE a.first_post_saved_at < a.social_connected_at + interval '1 day') AS saved_within_1d,
       count(*) FILTER (WHERE a.first_post_saved_at < a.social_connected_at + interval '7 days') AS saved_within_7d,
       count(*) FILTER (WHERE a.first_published_at < a.social_connected_at + interval '7 days') AS published_within_7d
FROM first_post_accounts a
LEFT JOIN LATERAL (
  SELECT true AS found, e.properties->>'source' AS source FROM funnel_event e
  WHERE e."userId" = a.user_id AND e.kind = 'social_connection_completed'
  ORDER BY e."occurredAt" LIMIT 1
) r ON true
WHERE a.social_connected_at < (now() AT TIME ZONE 'UTC') - interval '7 days'
GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;
ROLLBACK;
