import { type NextRequest, NextResponse } from "next/server";

import { z } from "zod";

import { canRefreshAnalytics, requirePostAnalytics } from "@/lib/post-analytics/access";
import { analyticsRequestSession } from "@/lib/post-analytics/http/request-session";
import { metaFollowerReport } from "@/lib/post-analytics/meta-followers";
import { analyticsPlatforms } from "@/lib/post-analytics/platform-access";
import { AnalyticsPeriodSchema } from "@/lib/post-analytics/schemas";
import { ForbiddenError, handleApiError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";

const schema = z.object({
  accountId: z.string().min(1),
  period: AnalyticsPeriodSchema,
  from: z.string().optional(),
  to: z.string().optional(),
});

export async function GET(req: NextRequest) {
  try {
    const { user } = await analyticsRequestSession(req, true, { action: "read_follower_analytics" });
    await requirePostAnalytics(user.id);
    if (!(await canRefreshAnalytics(user.id))) throw new ForbiddenError();
    const params = req.nextUrl.searchParams;
    const { userId, workspaceId } = await workspaceConnections(user.id, params.get("workspace"));
    const allowed = await analyticsPlatforms(user.id, userId, true);
    const report = await metaFollowerReport(userId, workspaceId, allowed, schema.parse(Object.fromEntries(params)));
    return NextResponse.json(report, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return handleApiError(error, req);
  }
}
