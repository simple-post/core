-- YouTube posts without a chosen visibility used to publish as public. From this release they publish as private,
-- which is what the composer shows. Posts already scheduled keep the visibility they were scheduled with.
UPDATE post SET "accountOptions" =
  CASE WHEN jsonb_typeof(post."accountOptions") = 'object' THEN post."accountOptions" ELSE '{}'::jsonb END || channels.options
FROM (
  SELECT p.id, jsonb_object_agg(
    a.id,
    CASE WHEN jsonb_typeof(p."accountOptions" -> a.id) = 'object' THEN p."accountOptions" -> a.id ELSE '{}'::jsonb END
      || '{"privacyStatus": "public"}'::jsonb
  ) AS options
  FROM post p
  JOIN "_ConnectedAccountToPost" link ON link."B" = p.id
  JOIN connected_account a ON a.id = link."A" AND a.platform = 'youtube'
  WHERE (
      p.status IN ('scheduled', 'pending')
      -- The next repeat copies the options of the post that was just published.
      OR (p.status = 'published' AND p."repeatRule" IS NOT NULL)
    )
    AND p."accountOptions" -> a.id ->> 'privacyStatus' IS NULL
    AND p."accountOptions" -> a.id ->> 'publishAt' IS NULL
    -- Changed options would read as different content where an upload already started.
    AND (p.status = 'published' OR NOT EXISTS (
      SELECT 1 FROM publish_checkpoint c WHERE c."postId" = p.id AND c."accountId" = a.id AND c.state <> 'failed'
    ))
  GROUP BY p.id
) channels
WHERE post.id = channels.id;
