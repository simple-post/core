import { type NextRequest, NextResponse } from "next/server";

import { connectNostrSigner, verifyNostrConnection } from "@simple-post/sdk";

import { handoffSource } from "@/lib/accounts/assistant-handoff";
import { measurementFailure, recordFunnelEvent } from "@/lib/analytics/events";
import { isSocialPlatformEnabled } from "@/lib/config";
import { serverMessage } from "@/lib/i18n/server";
import { requireAuth } from "@/lib/middleware/auth";
import { upsertConnectedAccount } from "@/lib/oauth/upsert";
import { NostrConnectRequestSchema } from "@/lib/openapi/schemas";
import { BadRequestError, handleApiError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";
export async function POST(request: NextRequest) {
  let source: "assistant_handoff" | undefined;
  let measurementUserId: string | null = null;
  try {
    const session = await requireAuth(request, { action: "connect_social_account", platform: "nostr" });
    measurementUserId = session.user.id;
    const { workspaceId } = await workspaceConnections(
      session.user.id,
      request.nextUrl.searchParams.get("workspace"),
      true,
    );
    const input = NostrConnectRequestSchema.safeParse(await request.json().catch(() => null));
    if (!input.success) throw new BadRequestError("Invalid Nostr connection details.");
    const body = input.data;
    source = handoffSource(body.handoffToken, session.user.id, "nostr");
    await recordFunnelEvent(measurementUserId, "social_connection_started", {
      properties: { platform: "nostr", source },
    });
    if (!isSocialPlatformEnabled("nostr")) {
      throw new BadRequestError(serverMessage("Nostr is not enabled in this environment"));
    }
    const accessToken = await connectNostrSigner(body.accessToken).catch(() => {
      throw new BadRequestError("Check your Nostr signer link and approve the connection in your signer.");
    });
    const user = await verifyNostrConnection({ accessToken, relays: body.relays }).catch(() => {
      throw new BadRequestError("Check your Nostr signer and public relay URLs.");
    });
    await upsertConnectedAccount({
      userId: session.user.id,
      ...(workspaceId && { workspaceId }),
      platform: "nostr",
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
      properties: { platform: "nostr", source },
    });
    return NextResponse.json({ success: true });
  } catch (error) {
    if (measurementUserId)
      await recordFunnelEvent(measurementUserId, "social_connection_failed", {
        properties: { platform: "nostr", source, reason: measurementFailure(error) },
      });
    return handleApiError(error, request);
  }
}
