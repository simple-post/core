import { type NextRequest, NextResponse } from "next/server";

import { canRefreshAnalytics, requirePostAnalytics } from "@/lib/post-analytics/access";
import { getAccountsAnalytics } from "@/lib/post-analytics/query";
import { AnalyticsRefreshModeSchema } from "@/lib/post-analytics/schemas";
import { refreshAccountAnalytics } from "@/lib/post-analytics/service";
import { handleApiError } from "@/lib/utils/errors";
import { youtubeUnsupported } from "@/lib/youtube/api-access";

import { analyticsPlatforms } from "../platform-access";

import { analyticsRequestSession } from "./request-session";

export async function analyticsAccounts(req: NextRequest, web: boolean) {
  try {
    const session = await analyticsRequestSession(req, web, { action: "read_account_analytics" });
    if (!web && req.nextUrl.searchParams.getAll("platform").includes("youtube")) youtubeUnsupported();
    await requirePostAnalytics(session.user.id);
    const allowedPlatforms = await analyticsPlatforms(session.user.id, session.user.id, web);
    const refresh = AnalyticsRefreshModeSchema.parse(req.nextUrl.searchParams.get("refresh") ?? "none");
    if (refresh !== "none" && (await canRefreshAnalytics(session.user.id))) {
      await refreshAccountAnalytics({
        userId: session.user.id,
        force: refresh === "force",
        reason: "manual",
        platforms: allowedPlatforms,
      });
    }
    return NextResponse.json({ accounts: await getAccountsAnalytics(session.user.id, null, allowedPlatforms) });
  } catch (error) {
    return handleApiError(error, req);
  }
}
