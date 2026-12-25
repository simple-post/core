import { type NextRequest, NextResponse } from "next/server";

import { engagementPlatforms } from "@/lib/engagement";
import { requireAuth } from "@/lib/middleware/auth";
import { refreshSocialInbox } from "@/lib/social/activity";
import { canViewLinkedInMentions } from "@/lib/social/permissions";
import { advancedInboxRefreshSchema, inboxRefreshSchema } from "@/lib/social/schemas";
import { BadRequestError, handleApiError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";
import { isExternalRestSession, youtubeUnsupported } from "@/lib/youtube/api-access";

export async function POST(req: NextRequest) {
  try {
    const session = await requireAuth(req);
    const { userId, workspaceId } = await workspaceConnections(
      session.user.id,
      req.nextUrl.searchParams.get("workspace"),
      true,
    );
    const engaged = await engagementPlatforms(userId, session.user.id);
    const body = (engaged.length > 0 ? advancedInboxRefreshSchema : inboxRefreshSchema).parse(
      await req.json().catch(() => {
        throw new BadRequestError("Expected an inbox refresh JSON object.");
      }),
    );
    if (isExternalRestSession(session) && (body.platform === "youtube" || body.platforms?.includes("youtube")))
      youtubeUnsupported();
    return NextResponse.json(
      await refreshSocialInbox(userId, {
        ...body,
        hideLinkedInMentions: !canViewLinkedInMentions(session, userId, req),
        excludeYouTube: isExternalRestSession(session),
        workspaceId,
        actorId: session.user.id,
      }),
    );
  } catch (error) {
    return handleApiError(error, req);
  }
}
