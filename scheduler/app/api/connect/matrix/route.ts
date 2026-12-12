import { type NextRequest, NextResponse } from "next/server";

import { verifyMatrixConnection } from "@simple-post/sdk";

import { handoffSource } from "@/lib/accounts/assistant-handoff";
import { measurementFailure, recordFunnelEvent } from "@/lib/analytics/events";
import { isSocialPlatformEnabled } from "@/lib/config";
import { serverMessage } from "@/lib/i18n/server";
import { requireAuth } from "@/lib/middleware/auth";
import { upsertConnectedAccount } from "@/lib/oauth/upsert";
import { MatrixConnectRequestSchema } from "@/lib/openapi/schemas";
import { BadRequestError, handleApiError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";
export async function POST(request: NextRequest) {
  let source: "assistant_handoff" | undefined;
  let measurementUserId: string | null = null;
  try {
    const session = await requireAuth(request, { action: "connect_social_account", platform: "matrix" });
    measurementUserId = session.user.id;
    const { workspaceId } = await workspaceConnections(
      session.user.id,
      request.nextUrl.searchParams.get("workspace"),
      true,
    );
    const input = MatrixConnectRequestSchema.safeParse(await request.json().catch(() => null));
    if (!input.success) throw new BadRequestError("Invalid Matrix connection details.");
    const body = input.data;
    source = handoffSource(body.handoffToken, session.user.id, "matrix");
    await recordFunnelEvent(measurementUserId, "social_connection_started", {
      properties: { platform: "matrix", source },
    });
    if (!isSocialPlatformEnabled("matrix")) {
      throw new BadRequestError(serverMessage("Matrix is not enabled in this environment"));
    }
    const user = await verifyMatrixConnection(body).catch(() => {
      throw new BadRequestError("Check your Matrix credentials and destination permissions.");
    });
    await upsertConnectedAccount({
      userId: session.user.id,
      ...(workspaceId && { workspaceId }),
      platform: "matrix",
      platformAccountId: user.id,
      accessToken: body.accessToken,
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
      properties: { platform: "matrix", source },
    });
    return NextResponse.json({ success: true });
  } catch (error) {
    if (measurementUserId)
      await recordFunnelEvent(measurementUserId, "social_connection_failed", {
        properties: { platform: "matrix", source, reason: measurementFailure(error) },
      });
    return handleApiError(error, request);
  }
}
