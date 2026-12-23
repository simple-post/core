import { type NextRequest, NextResponse } from "next/server";

import { intersectPlatforms } from "@/lib/feature-platforms";
import { canRefreshAnalytics, requirePostAnalytics } from "@/lib/post-analytics/access";
import { resolvePeriod } from "@/lib/post-analytics/periods";
import { getAnalyticsSummary } from "@/lib/post-analytics/query";
import { analyticsSummaryQuerySchema, searchParamsToObject } from "@/lib/post-analytics/schemas";
import { ensureAnalyticsRowsForUser, refreshAnalyticsForUser } from "@/lib/post-analytics/service";
import { BadRequestError, handleApiError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";
import { isExternalRestSession, youtubeUnsupported, assertSupportedAccounts } from "@/lib/youtube/api-access";

import { analyticsPlatforms } from "../platform-access";

import { analyticsRequestSession } from "./request-session";

export async function analyticsSummary(req: NextRequest, web: boolean) {
  try {
    const session = await analyticsRequestSession(req, web, { action: "read_analytics_summary" });
    await requirePostAnalytics(session.user.id);
    const { userId, workspaceId, canManage } = await workspaceConnections(
      session.user.id,
      req.nextUrl.searchParams.get("workspace"),
    );
    const allowedPlatforms = await analyticsPlatforms(session.user.id, userId, web);
    const query = analyticsSummaryQuerySchema.parse(searchParamsToObject(req.nextUrl.searchParams));
    if (isExternalRestSession(session)) {
      if (query.platform?.includes("youtube")) youtubeUnsupported();
      if (query.accountId) await assertSupportedAccounts(userId, query.accountId);
    }
    let period;
    try {
      period = resolvePeriod(query);
    } catch (error) {
      throw new BadRequestError(error instanceof Error ? error.message : "Invalid period");
    }

    // Activity covers gains on older posts too, so it is not limited to posts published in the period.
    const since = query.period === "all_time" || query.mode === "activity" ? undefined : period.start;
    await (canManage && query.refresh && query.refresh !== "none" && (await canRefreshAnalytics(session.user.id))
      ? refreshAnalyticsForUser(userId, {
          workspaceId,
          since,
          // Refresh only what the report shows (granted platforms, selected accounts): a
          // Bluesky-only request must not spend X quota.
          platforms: intersectPlatforms(allowedPlatforms, query.platform?.length ? query.platform : undefined),
          accountIds: query.accountId,
          force: query.refresh === "force",
        })
      : ensureAnalyticsRowsForUser(userId, {
          since,
          workspaceId,
          platforms: intersectPlatforms(allowedPlatforms, query.platform?.length ? query.platform : undefined),
        }));

    const summary = await getAnalyticsSummary(userId, {
      ...query,
      splitTimeline: web,
      workspaceId,
      platforms: query.platform,
      allowedPlatforms,
      accountIds: query.accountId,
    });
    return NextResponse.json({ summary });
  } catch (error) {
    return handleApiError(error, req);
  }
}
