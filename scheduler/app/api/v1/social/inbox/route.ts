import { type NextRequest, NextResponse } from "next/server";

import { engagementPlatforms } from "@/lib/engagement";
import { requireSocialInbox } from "@/lib/features";
import { requireReadAuth } from "@/lib/middleware/auth";
import { getSocialInbox } from "@/lib/social/activity";
import { canViewLinkedInMentions } from "@/lib/social/permissions";
import { advancedInboxQuerySchema, inboxQuerySchema } from "@/lib/social/schemas";
import { handleApiError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";
import { assertSupportedAccounts, isExternalRestSession, youtubeUnsupported } from "@/lib/youtube/api-access";

export async function GET(req: NextRequest) {
  try {
    const session = await requireReadAuth(req);
    await requireSocialInbox(session.user.id);
    const { userId, workspaceId } = await workspaceConnections(
      session.user.id,
      req.nextUrl.searchParams.get("workspace"),
    );
    const query = req.nextUrl.searchParams;
    const needsReply = query.get("needsReply");
    const engaged = await engagementPlatforms(userId, session.user.id);
    const options = (engaged.length > 0 ? advancedInboxQuerySchema : inboxQuerySchema).parse({
      platforms: query.has("platform") ? query.getAll("platform") : undefined,
      kind: query.get("kind") ?? undefined,
      accountId: query.get("accountId") ?? undefined,
      cursor: query.get("cursor") ?? undefined,
      needsReply: needsReply === "true" ? true : needsReply === "false" ? false : (needsReply ?? undefined),
      limit: query.has("limit") ? Number(query.get("limit")) : undefined,
    });
    if (options.accountId && isExternalRestSession(session)) await assertSupportedAccounts(userId, [options.accountId]);
    if (isExternalRestSession(session) && options.platforms?.includes("youtube")) youtubeUnsupported();
    return NextResponse.json(
      await getSocialInbox(userId, {
        ...options,
        answered: !options.needsReply && query.get("answered") === "true",
        hideLinkedInMentions: !canViewLinkedInMentions(session, userId, req),
        excludeYouTube: isExternalRestSession(session),
        workspaceId,
        actorId: session.user.id,
      }),
      {
        headers: { "Cache-Control": "private, no-store" },
      },
    );
  } catch (error) {
    return handleApiError(error, req);
  }
}
