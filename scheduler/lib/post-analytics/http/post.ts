import { type NextRequest, NextResponse } from "next/server";

import { serverMessage } from "@/lib/i18n/server";
import { canRefreshAnalytics, requirePostAnalytics } from "@/lib/post-analytics/access";
import { getPostAnalyticsView } from "@/lib/post-analytics/query";
import { AnalyticsRefreshModeSchema } from "@/lib/post-analytics/schemas";
import { ensureAnalyticsRowsForUser, refreshAnalyticsForUser } from "@/lib/post-analytics/service";
import { handleApiError, NotFoundError } from "@/lib/utils/errors";

import { analyticsPlatforms } from "../platform-access";

import { analyticsRequestSession } from "./request-session";

/**
 * Analytics for one post across all accounts it was published to. Stale
 * values are refreshed from the platforms first unless refresh=none.
 */
export async function postAnalytics(req: NextRequest, web: boolean, id: string) {
  try {
    const session = await analyticsRequestSession(req, web, { action: "read_post_analytics", postId: id });
    await requirePostAnalytics(session.user.id);
    const allowedPlatforms = await analyticsPlatforms(session.user.id, session.user.id, web);
    const refresh = AnalyticsRefreshModeSchema.parse(req.nextUrl.searchParams.get("refresh") ?? "auto");

    await ensureAnalyticsRowsForUser(session.user.id, { postIds: [id], platforms: allowedPlatforms });
    const exists = await getPostAnalyticsView(session.user.id, id, null, allowedPlatforms);
    if (!exists) throw new NotFoundError(serverMessage("Post not found"));

    if (refresh !== "none" && (await canRefreshAnalytics(session.user.id))) {
      await refreshAnalyticsForUser(session.user.id, {
        postIds: [id],
        platforms: allowedPlatforms,
        force: refresh === "force",
        budgetMs: 12_000,
        accounts: false,
      });
      const analytics = await getPostAnalyticsView(session.user.id, id, null, allowedPlatforms);
      return NextResponse.json({ analytics });
    }
    return NextResponse.json({ analytics: exists });
  } catch (error) {
    return handleApiError(error, req);
  }
}
