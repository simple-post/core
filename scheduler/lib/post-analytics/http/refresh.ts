import { type NextRequest, NextResponse } from "next/server";

import { intersectPlatforms } from "@/lib/feature-platforms";
import { requirePostAnalytics } from "@/lib/post-analytics/access";
import { resolvePeriod } from "@/lib/post-analytics/periods";
import { analyticsRefreshRequestSchema } from "@/lib/post-analytics/schemas";
import { refreshAnalyticsForUser } from "@/lib/post-analytics/service";
import { BadRequestError, handleApiError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";
import { assertSupportedAccounts, isExternalRestSession, youtubeUnsupported } from "@/lib/youtube/api-access";

import { analyticsPlatforms } from "../platform-access";

import { analyticsRequestSession } from "./request-session";

/**
 * Refreshes stale analytics from the platforms (all recent posts, a period,
 * or specific posts). Bounded in time; call again to continue when
 * `posts.skipped` is non-zero.
 */
export async function analyticsRefresh(req: NextRequest, web: boolean) {
  try {
    const session = await analyticsRequestSession(req, web, { action: "refresh_analytics" });
    await requirePostAnalytics(session.user.id);
    const { userId, workspaceId } = await workspaceConnections(
      session.user.id,
      req.nextUrl.searchParams.get("workspace"),
      true,
    );
    const allowedPlatforms = await analyticsPlatforms(session.user.id, userId, web);
    const body = analyticsRefreshRequestSchema.parse(await req.json().catch(() => ({})));
    if (isExternalRestSession(session)) {
      if (body.platforms?.includes("youtube")) youtubeUnsupported();
      if (body.accountIds) await assertSupportedAccounts(userId, body.accountIds);
    }
    let since: Date | undefined;
    if (!body.postIds && body.period !== "all_time" && body.mode !== "activity") {
      try {
        since = resolvePeriod({ ...body, period: body.period ?? "last_90d" }).start;
      } catch (error) {
        throw new BadRequestError(error instanceof Error ? error.message : "Invalid period");
      }
    }
    const result = await refreshAnalyticsForUser(userId, {
      workspaceId,
      since,
      postIds: body.postIds,
      accountIds: body.accountIds,
      force: body.force,
      platforms: intersectPlatforms(allowedPlatforms, body.platforms?.length ? body.platforms : undefined),
    });
    return NextResponse.json(result);
  } catch (error) {
    return handleApiError(error, req);
  }
}
