import { type NextRequest, NextResponse } from "next/server";

import { verifyDiscordConnection } from "@simple-post/sdk";

import { handoffSource } from "@/lib/accounts/assistant-handoff";
import { measurementFailure, recordFunnelEvent } from "@/lib/analytics/events";
import { isSocialPlatformEnabled } from "@/lib/config";
import { beginDiscord } from "@/lib/discord/install";
import { discordMode } from "@/lib/discord/managed";
import { serverMessage } from "@/lib/i18n/server";
import { requireAuth } from "@/lib/middleware/auth";
import { upsertConnectedAccount } from "@/lib/oauth/upsert";
import { DiscordConnectRequestSchema } from "@/lib/openapi/schemas";
import { BadRequestError, handleApiError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";

export async function GET(request: NextRequest) {
  try {
    return await beginDiscord(request);
  } catch (error) {
    return handleApiError(error, request);
  }
}

export async function POST(request: NextRequest) {
  let source: "assistant_handoff" | undefined;
  let measurementUserId: string | null = null;
  try {
    const session = await requireAuth(request, { action: "connect_social_account", platform: "discord" });
    measurementUserId = session.user.id;
    if (discordMode() !== "manual") throw new BadRequestError("Use the Discord server installer.");
    const { workspaceId } = await workspaceConnections(
      session.user.id,
      request.nextUrl.searchParams.get("workspace"),
      true,
    );
    const input = DiscordConnectRequestSchema.safeParse(await request.json().catch(() => null));
    if (!input.success) throw new BadRequestError("Invalid Discord connection details.");
    const body = input.data;
    source = handoffSource(body.handoffToken, session.user.id, "discord");
    await recordFunnelEvent(measurementUserId, "social_connection_started", {
      properties: { platform: "discord", source },
    });
    if (!isSocialPlatformEnabled("discord")) {
      throw new BadRequestError(serverMessage("Discord is not enabled in this environment"));
    }
    const user = await verifyDiscordConnection(body).catch(() => {
      throw new BadRequestError("Check your Discord credentials and destination permissions.");
    });
    await upsertConnectedAccount({
      userId: session.user.id,
      ...(workspaceId && { workspaceId }),
      platform: "discord",
      platformAccountId: user.id,
      accessToken: body.botToken,
      refreshToken: null,
      expiresAt: null,
      scope: null,
      username: user.username,
      displayName: user.displayName,
      email: null,
      profilePicture: null,
      tokenMetadata: user.metadata,
    });
    await recordFunnelEvent(session.user.id, "social_connection_completed", {
      properties: { platform: "discord", source },
    });
    return NextResponse.json({ success: true });
  } catch (error) {
    if (measurementUserId)
      await recordFunnelEvent(measurementUserId, "social_connection_failed", {
        properties: { platform: "discord", source, reason: measurementFailure(error) },
      });
    return handleApiError(error, request);
  }
}
