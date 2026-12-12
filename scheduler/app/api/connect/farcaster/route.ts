import { type NextRequest, NextResponse } from "next/server";

import { verifyFarcasterConnection, prepareFarcasterSigner, registerFarcasterSigner } from "@simple-post/sdk";

import { handoffSource } from "@/lib/accounts/assistant-handoff";
import { measurementFailure, recordFunnelEvent } from "@/lib/analytics/events";
import { isSocialPlatformEnabled } from "@/lib/config";
import { requireAuth } from "@/lib/middleware/auth";
import { upsertConnectedAccount } from "@/lib/oauth/upsert";
import { FarcasterConnectRequestSchema } from "@/lib/openapi/schemas";
import { BadRequestError, handleApiError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";
export async function POST(request: NextRequest) {
  let source: "assistant_handoff" | undefined;
  let measurementUserId: string | null = null;
  try {
    const session = await requireAuth(request, { action: "connect_social_account", platform: "farcaster" });
    measurementUserId = session.user.id;
    const { workspaceId } = await workspaceConnections(
      session.user.id,
      request.nextUrl.searchParams.get("workspace"),
      true,
    );
    const input = FarcasterConnectRequestSchema.safeParse(await request.json().catch(() => null));
    if (!input.success) throw new BadRequestError("Invalid Farcaster connection details.");
    const body = input.data;
    source = handoffSource(body.handoffToken, session.user.id, "farcaster");
    if (!isSocialPlatformEnabled("farcaster")) {
      throw new BadRequestError("Farcaster is not enabled in this environment.");
    }
    const invalid = () => new BadRequestError("Check the Snapchain server, FID, storage and signer permissions.");
    if ("prepare" in body) {
      const challenge = await prepareFarcasterSigner(body, body.prepare.address, body.prepare.key).catch(() => {
        throw invalid();
      });
      return NextResponse.json(challenge, { headers: { "Cache-Control": "no-store" } });
    }
    await recordFunnelEvent(measurementUserId, "social_connection_started", {
      properties: { platform: "farcaster", source },
    });
    let user;
    if (body.approval) {
      await registerFarcasterSigner(body, body.approval).catch(() => {
        throw invalid();
      });
      // Acceptance precedes consensus. Poll only reads. Retrying a POST could
      // register a second signer after a lost response.
      for (const delay of [400, 800, 1500]) {
        await new Promise((resolve) => setTimeout(resolve, delay));
        user = await verifyFarcasterConnection(body, { requireScoped: true }).catch(() => null);
        if (user) break;
      }
    }
    user ??= await verifyFarcasterConnection(body, { requireScoped: true }).catch(() => {
      throw invalid();
    });
    await upsertConnectedAccount({
      userId: session.user.id,
      ...(workspaceId && { workspaceId }),
      platform: "farcaster",
      platformAccountId: user.id,
      accessToken: body.accessToken,
      refreshToken: null,
      expiresAt: null,
      scope: user.canLike ? "casts reactions" : "casts",
      username: user.username,
      displayName: user.displayName,
      email: null,
      profilePicture: null,
      tokenMetadata: user.metadata,
    });
    await recordFunnelEvent(session.user.id, "social_connection_completed", {
      properties: { platform: "farcaster", source },
    });
    return NextResponse.json({ success: true });
  } catch (error) {
    if (measurementUserId)
      await recordFunnelEvent(measurementUserId, "social_connection_failed", {
        properties: { platform: "farcaster", source, reason: measurementFailure(error) },
      });
    return handleApiError(error, request);
  }
}
