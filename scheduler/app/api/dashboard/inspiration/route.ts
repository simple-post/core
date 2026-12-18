import { type NextRequest, NextResponse } from "next/server";

import { Prisma } from "@prisma/client";
import { subMonths } from "date-fns";

import { hasFeature } from "@/lib/features";
import { analyticsRequestSession } from "@/lib/post-analytics/http/request-session";
import { analyticsPlatforms } from "@/lib/post-analytics/platform-access";
import { requireRecycling } from "@/lib/posting/recycling";
import { prisma } from "@/lib/prisma";
import { handleApiError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";

export async function GET(req: NextRequest) {
  try {
    const {
      user: { id: userId },
    } = await analyticsRequestSession(req, true, {});
    await requireRecycling(userId);
    const { userId: owner, workspaceId } = await workspaceConnections(
      userId,
      req.nextUrl.searchParams.get("workspace"),
    );
    const platforms = (await hasFeature(userId, "POST_ANALYTICS")) ? await analyticsPlatforms(userId, owner, true) : [];
    const cutoff = subMonths(new Date(), 1);
    // Rank before filtering by age so queued and recent copies suppress older
    // siblings. Match edited reposts by lineage and manual copies by text.
    const posts = await prisma.$queryRaw`
      WITH scoped AS (
        SELECT d.id,d.message,d."publishedAt",d.status,d."scheduledFor",d."createdAt",d."repostedAt",d."recycledFromId",
        ${workspaceId ? Prisma.sql`t.id` : Prisma.sql`d.id`} AS target
        FROM post d
        ${
          workspaceId
            ? Prisma.sql`JOIN "TeamReview" r ON r.id=d."workspaceReviewId"
          JOIN "TeamPost" t ON t.id=r."postId" AND t."currentReviewId"=r.id
          WHERE t."workspaceId"=${workspaceId}`
            : Prisma.sql`WHERE d."workspaceReviewId" IS NULL`
        }
        AND d."userId"=${owner} AND d.status IN ('published','scheduled','pending','draft')
      ), history AS (
        SELECT id,target, message, "publishedAt", status,
          coalesce("recycledFromId",target) AS family,
          coalesce(nullif(lower(trim(message)),''),id) AS content,
          greatest(coalesce("publishedAt","scheduledFor","createdAt"),"repostedAt") AS activity
        FROM scoped
      ), ranked AS (
        SELECT *,
          row_number() OVER (PARTITION BY family ORDER BY activity DESC,id) AS family_rank,
          row_number() OVER (PARTITION BY content ORDER BY activity DESC,id) AS content_rank
        FROM history
      )
      SELECT p.target AS id, left(p.message,240) AS message, p."publishedAt",
        (SELECT coalesce(m."thumbnailUrl", CASE WHEN m.type='image' THEN m.url END)
         FROM media_file m WHERE m."postId"=p.id ORDER BY m."createdAt" LIMIT 1) AS thumbnail
      FROM ranked p
      LEFT JOIN (
        SELECT "postId", sum(engagements) AS score FROM post_analytics
        WHERE "userId"=${owner} ${platforms ? Prisma.sql`AND platform = ANY(${platforms}::text[])` : Prisma.empty}
        GROUP BY "postId"
      ) a ON a."postId"=p.id
      WHERE family_rank=1 AND content_rank=1 AND p.status='published'
        AND p."publishedAt" <= ${cutoff} AND activity <= ${cutoff}
      ORDER BY -ln(1-random()) / (1 + ln(1 + greatest(0,coalesce(score,0)))) LIMIT 3
    `;
    return NextResponse.json({ posts }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return handleApiError(error, req);
  }
}
