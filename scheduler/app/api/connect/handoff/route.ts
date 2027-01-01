import { type NextRequest, NextResponse } from "next/server";

import { handoffSource } from "@/lib/accounts/assistant-handoff";
import { measurementFailure, recordFunnelEvent } from "@/lib/analytics/events";
import { getPlatformById, isSocialPlatformEnabled } from "@/lib/config";
import { serverMessage } from "@/lib/i18n/server";
import { requireAuth } from "@/lib/middleware/auth";
import { getPlatformOAuthConfig } from "@/lib/oauth/config";
import { BadRequestError, handleApiError } from "@/lib/utils/errors";
import { isExternalRestSession, youtubeUnsupported } from "@/lib/youtube/api-access";

export async function POST(request: NextRequest) {
  let measurementUserId: string | null = null;
  let measurementPlatform = "unknown";
  try {
    const session = await requireAuth(request, { action: "connect_social_account_handoff" });
    measurementUserId = session.user.id;
    let body;
    try {
      body = await request.json();
    } catch (error) {
      // The browser can navigate away while the incoming body is streaming.
      // Scope cancellation to the read so real OAuth and database errors still surface.
      if (
        request.signal.aborted ||
        (error instanceof Error && (error.name === "AbortError" || ("code" in error && error.code === "ECONNRESET")))
      ) {
        return new NextResponse(null, { status: 499 });
      }
      throw error;
    }
    const { platform, handoffToken } = body;
    if (typeof platform !== "string" || !isSocialPlatformEnabled(platform))
      throw new BadRequestError(serverMessage("This platform is not available for connection."));
    if (isExternalRestSession(session) && platform === "youtube") youtubeUnsupported();
    measurementPlatform = platform;
    const config = getPlatformById(platform);
    if (!config || config.id !== platform)
      throw new BadRequestError(serverMessage("This platform is not available for connection."));
    const source = handoffSource(handoffToken ?? "", session.user.id, platform);
    if (config.connectionType !== "manual" && !getPlatformOAuthConfig(platform)?.clientId)
      throw new BadRequestError(serverMessage("This platform is not configured for connection."));
    await recordFunnelEvent(session.user.id, "social_connection_link_opened", {
      key: `assistant-link:${handoffToken}`,
      properties: { platform, source },
    });
    return NextResponse.json(
      {
        connectionType: config.connectionType,
        ...(config.connectionType === "oauth" && {
          startUrl: `/api/connect/${platform}?handoffToken=${encodeURIComponent(handoffToken)}`,
        }),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (measurementUserId)
      await recordFunnelEvent(measurementUserId, "social_connection_failed", {
        properties: {
          platform: measurementPlatform,
          source: "assistant_handoff",
          entrypoint: "handoff_validation",
          reason: measurementFailure(error),
        },
      });
    return handleApiError(error, request);
  }
}
