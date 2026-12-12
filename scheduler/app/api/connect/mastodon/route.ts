import { type NextRequest, NextResponse } from "next/server";

import { verifyMastodonAccount } from "@simple-post/sdk";

import { handoffSource } from "@/lib/accounts/assistant-handoff";
import { measurementFailure, recordFunnelEvent } from "@/lib/analytics/events";
import { isSocialPlatformEnabled } from "@/lib/config";
import { serverMessage } from "@/lib/i18n/server";
import { requireAuth } from "@/lib/middleware/auth";
import { upsertConnectedAccount } from "@/lib/oauth/upsert";
import { MastodonConnectRequestSchema } from "@/lib/openapi/schemas";
import { BadRequestError, handleApiError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";

export async function POST(request: NextRequest) {
  const platform = "mastodon";
  let source: "assistant_handoff" | undefined;
  let userId: string | undefined;
  try {
    const session = await requireAuth(request, { action: "connect_social_account", platform });
    userId = session.user.id;
    const { workspaceId } = await workspaceConnections(userId, request.nextUrl.searchParams.get("workspace"), true);
    if (!isSocialPlatformEnabled(platform)) throw new BadRequestError(serverMessage("Mastodon is disabled."));
    const parsed = MastodonConnectRequestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new BadRequestError(serverMessage("Check the Mastodon server URL and access token."));
    const { instanceUrl, accessToken, handoffToken } = parsed.data;
    source = handoffSource(handoffToken, userId, platform);
    await recordFunnelEvent(userId, "social_connection_started", { properties: { platform, source } });
    const profile = await verifyMastodonAccount({ instanceUrl, accessToken }).catch(() => {
      throw new BadRequestError(serverMessage("Check the Mastodon server URL and access token."));
    });
    await upsertConnectedAccount({
      userId,
      ...(workspaceId && { workspaceId }),
      platform,
      accessToken,
      platformAccountId: profile.platformAccountId,
      refreshToken: null,
      expiresAt: null,
      scope: null,
      email: null,
      username: profile.username,
      displayName: profile.displayName,
      profilePicture: profile.profilePicture ?? null,
      tokenMetadata: { instanceUrl: profile.instanceUrl },
    });
    await recordFunnelEvent(userId, "social_connection_completed", { properties: { platform, source } });
    return NextResponse.json({ success: true });
  } catch (error) {
    if (userId)
      await recordFunnelEvent(userId, "social_connection_failed", {
        properties: { platform, source, reason: measurementFailure(error) },
      });
    return handleApiError(error, request);
  }
}
