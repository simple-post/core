import { matchesThreadsLink, type threadsLookupTarget } from "@simple-post/sdk";

import { prisma } from "@/lib/prisma";

type Candidate = {
  source: "monitor" | "inbox" | "history";
  postId: string;
  permalink: string;
  author: string | null;
};

/** Reuse only provider ID/URL pairs on this connection. Never trust a user-supplied Feed URL or calendar marker. */
export async function cachedThreadsPost(
  userId: string,
  workspaceId: string | null,
  accountId: string,
  target: ReturnType<typeof threadsLookupTarget>,
) {
  if (!target.code) return;
  const needle = "/" + target.code;
  const candidates = await prisma.$queryRaw<Candidate[]>`
    WITH eligible AS (
      SELECT id FROM connected_account WHERE id=${accountId} AND "userId"=${userId}
        AND "workspaceId" IS NOT DISTINCT FROM ${workspaceId}::text AND platform='threads'
    ), matches AS (
      SELECT 'monitor' AS source, d."nativeId" AS "postId", d.url AS permalink, d.author
      FROM social_discovery d JOIN eligible e ON e.id=d."accountId"
      WHERE NOT d.dismissed AND strpos(d.url,${needle})>0
      UNION ALL
      SELECT 'inbox', i."nativeId", i."nativeUrl", i.author->>'username'
      FROM social_activity_item i JOIN eligible e ON e.id=i."accountId"
      WHERE i."userId"=${userId} AND i.platform='threads' AND strpos(i."nativeUrl",${needle})>0
      UNION ALL
      SELECT 'history', delivery->>'postId', delivery->>'postUrl', NULL
      FROM eligible e JOIN "_ConnectedAccountToPost" a ON a."A"=e.id JOIN post p ON p.id=a."B"
      CROSS JOIN LATERAL jsonb_array_elements(
        jsonb_build_array(p."accountResults"->e.id) ||
        CASE WHEN jsonb_typeof(p."threadResults"->e.id)='array' THEN p."threadResults"->e.id ELSE '[]'::jsonb END
      ) AS segments(delivery)
      WHERE p."userId"=${userId} AND delivery->>'success'='true' AND strpos(delivery->>'postUrl',${needle})>0
    )
    SELECT * FROM matches WHERE "postId" ~ '^[1-9][0-9]*$' LIMIT 20`;
  const hits = candidates.filter((row) => matchesThreadsLink(target, row.permalink, row.author ?? undefined));
  const hit = hits[0];
  if (!hit || hits.some((row) => row.postId !== hit.postId)) return;
  return {
    found: true as const,
    source: hit.source,
    postId: hit.postId,
    username: target.username,
    permalink: hit.permalink.split(/[?#]/u)[0],
    requests: 0,
    postsChecked: 0,
  };
}
