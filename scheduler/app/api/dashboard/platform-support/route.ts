import { type NextRequest, NextResponse } from "next/server";

import { supportsPostAnalytics } from "@simple-post/sdk/analytics";
import { mapPlatformName } from "@simple-post/sdk/platform-names";

import { scopedFeaturePlatforms } from "@/lib/feature-platforms";
import { hasFeature } from "@/lib/features";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { splitPlatformSupport } from "@/lib/platform-support";
import { PAUSED_ANALYTICS_PLATFORMS } from "@/lib/post-analytics/permissions";
import { supportsInbox } from "@/lib/social/activity";
import { BadRequestError, ForbiddenError, handleApiError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";

export const dynamic = "force-dynamic";

const features = {
  analytics: {
    feature: "POST_ANALYTICS",
    implemented: (platform: string) =>
      supportsPostAnalytics(platform) && !PAUSED_ANALYTICS_PLATFORMS.includes(platform),
  },
  inbox: { feature: "SOCIAL_INBOX", implemented: supportsInbox },
} as const;

export async function GET(req: NextRequest) {
  try {
    const session = await requireBrowserSession(req);
    const name = req.nextUrl.searchParams.get("feature");
    if (name !== "analytics" && name !== "inbox") throw new BadRequestError("Unknown feature");
    const { feature, implemented } = features[name];
    if (!(await hasFeature(session.user.id, feature))) throw new ForbiddenError("This feature is not enabled.");
    const { userId } = await workspaceConnections(session.user.id, req.nextUrl.searchParams.get("workspace"));
    const granted = await scopedFeaturePlatforms(feature, session.user.id, userId);
    return NextResponse.json(splitPlatformSupport(granted?.map(mapPlatformName), implemented, name), {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    return handleApiError(error, req);
  }
}
