import { type NextRequest, NextResponse } from "next/server";

import { loginLemmy, verifyLemmyConnection } from "@simple-post/sdk";

import { handoffSource } from "@/lib/accounts/assistant-handoff";
import { measurementFailure, recordFunnelEvent } from "@/lib/analytics/events";
import { isSocialPlatformEnabled } from "@/lib/config";
import { requireAuth } from "@/lib/middleware/auth";
import { upsertConnectedAccount } from "@/lib/oauth/upsert";
import { LemmyConnectRequestSchema } from "@/lib/openapi/schemas";
import { BadRequestError, handleApiError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";
export async function POST(request: NextRequest) {
  let source: "assistant_handoff" | undefined;
  let measurementUserId: string | null = null;
  try {
    const session = await requireAuth(request, { action: "connect_social_account", platform: "lemmy" });
    measurementUserId = session.user.id;
    const { workspaceId } = await workspaceConnections(
      session.user.id,
      request.nextUrl.searchParams.get("workspace"),
      true,
    );
    const input = LemmyConnectRequestSchema.safeParse(await request.json().catch(() => null));
    if (!input.success) throw new BadRequestError("Invalid Lemmy connection details.");
    const body = input.data;
    source = handoffSource(body.handoffToken, session.user.id, "lemmy");
    await recordFunnelEvent(measurementUserId, "social_connection_started", {
      properties: { platform: "lemmy", source },
    });
    if (!isSocialPlatformEnabled("lemmy")) {
      throw new BadRequestError("Lemmy is not enabled in this environment.");
    }
    const accessToken =
      "accessToken" in body
        ? body.accessToken
        : await loginLemmy(body).catch(() => {
            throw new BadRequestError("Check the Lemmy server, username, password and verification code.");
          });
    const user = await verifyLemmyConnection({
      instanceUrl: body.instanceUrl,
      community: body.community,
      accessToken,
    }).catch(() => {
      throw new BadRequestError("Check your Lemmy credentials and destination permissions.");
    });
    if (user.restricted) throw new BadRequestError("Only moderators can post in this Lemmy community.");
    await upsertConnectedAccount({
      userId: session.user.id,
      ...(workspaceId && { workspaceId }),
      platform: "lemmy",
      platformAccountId: user.id,
      accessToken,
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
      properties: { platform: "lemmy", source },
    });
    return NextResponse.json({ success: true });
  } catch (error) {
    if (measurementUserId)
      await recordFunnelEvent(measurementUserId, "social_connection_failed", {
        properties: { platform: "lemmy", source, reason: measurementFailure(error) },
      });
    return handleApiError(error, request);
  }
}
