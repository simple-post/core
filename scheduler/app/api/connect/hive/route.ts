import { type NextRequest, NextResponse } from "next/server";

import { verifyHiveConnection } from "@simple-post/sdk";

import { handoffSource } from "@/lib/accounts/assistant-handoff";
import { measurementFailure, recordFunnelEvent } from "@/lib/analytics/events";
import { isSocialPlatformEnabled } from "@/lib/config";
import { serverMessage } from "@/lib/i18n/server";
import { requireAuth } from "@/lib/middleware/auth";
import { upsertConnectedAccount } from "@/lib/oauth/upsert";
import { HiveConnectRequestSchema } from "@/lib/openapi/schemas";
import { BadRequestError, handleApiError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";
export async function POST(request: NextRequest) {
  let source: "assistant_handoff" | undefined;
  let measurementUserId: string | null = null;
  try {
    const session = await requireAuth(request, { action: "connect_social_account", platform: "hive" });
    measurementUserId = session.user.id;
    const { workspaceId } = await workspaceConnections(
      session.user.id,
      request.nextUrl.searchParams.get("workspace"),
      true,
    );
    const input = HiveConnectRequestSchema.safeParse(await request.json().catch(() => null));
    if (!input.success) throw new BadRequestError("Invalid Hive connection details.");
    const body = input.data;
    source = handoffSource(body.handoffToken, session.user.id, "hive");
    await recordFunnelEvent(measurementUserId, "social_connection_started", {
      properties: { platform: "hive", source },
    });
    if (!isSocialPlatformEnabled("hive")) {
      throw new BadRequestError(serverMessage("Hive is not enabled in this environment"));
    }
    const user = await verifyHiveConnection({ username: body.username, postingKey: body.postingKey }).catch(() => {
      throw new BadRequestError(
        "Check your Hive username and dedicated posting key. Never use your master password, active, owner or memo key.",
      );
    });
    await upsertConnectedAccount({
      userId: session.user.id,
      ...(workspaceId && { workspaceId }),
      platform: "hive",
      platformAccountId: user.id,
      accessToken: body.postingKey,
      refreshToken: null,
      expiresAt: null,
      scope: null,
      username: user.username,
      displayName: user.displayName,
      email: null,
      profilePicture: null,
    });
    await recordFunnelEvent(session.user.id, "social_connection_completed", {
      properties: { platform: "hive", source },
    });
    return NextResponse.json({ success: true });
  } catch (error) {
    if (measurementUserId)
      await recordFunnelEvent(measurementUserId, "social_connection_failed", {
        properties: { platform: "hive", source, reason: measurementFailure(error) },
      });
    return handleApiError(error, request);
  }
}
