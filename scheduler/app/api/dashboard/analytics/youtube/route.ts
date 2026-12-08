import { type NextRequest, NextResponse } from "next/server";

import * as z from "zod";

import { requirePostAnalytics } from "@/lib/post-analytics/access";
import { analyticsRequestSession } from "@/lib/post-analytics/http/request-session";
import { analyticsPlatforms } from "@/lib/post-analytics/platform-access";
import { AnalyticsPeriodSchema } from "@/lib/post-analytics/schemas";
import { getYouTubeChannelReport } from "@/lib/post-analytics/youtube-channel";
import { ForbiddenError, handleApiError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";

const querySchema = z.object({
  period: AnalyticsPeriodSchema.default("last_30d"),
  from: z.string().optional(),
  to: z.string().optional(),
  accountId: z.string().min(1).optional(),
});

export async function GET(req: NextRequest) {
  try {
    const session = await analyticsRequestSession(req, true, { action: "read_youtube_channel_analytics" });
    await requirePostAnalytics(session.user.id);
    const { searchParams } = req.nextUrl;
    const { userId, workspaceId } = await workspaceConnections(session.user.id, searchParams.get("workspace"));
    const platforms = await analyticsPlatforms(session.user.id, userId, true);
    if (platforms && !platforms.includes("youtube"))
      throw new ForbiddenError("YouTube analytics are not enabled for this account.");
    const query = querySchema.parse(Object.fromEntries(searchParams));
    return NextResponse.json(await getYouTubeChannelReport(userId, workspaceId, query), {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    return handleApiError(error, req);
  }
}
