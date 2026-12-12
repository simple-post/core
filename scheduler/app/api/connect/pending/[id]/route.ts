import { type NextRequest, NextResponse } from "next/server";

import { usesInstagramFacebookLogin } from "@/lib/accounts/instagram-facebook";
import { allowsNewInstagramFacebookConnections } from "@/lib/accounts/instagram-facebook-config";
import { getReconnectImpact } from "@/lib/accounts/reconnect-impact";
import { measurementFailure, recordFunnelEvent } from "@/lib/analytics/events";
import { isSocialPlatformEnabled } from "@/lib/config";
import { saveDiscordChannels, showDiscordChannels } from "@/lib/discord/install";
import { serverMessage } from "@/lib/i18n/server";
import { requireAuth } from "@/lib/middleware/auth";
import { upsertConnectedAccount } from "@/lib/oauth";
import { pendingSlackAccounts, type PendingSlackInstallation } from "@/lib/oauth/callbacks/slack";
import { CONNECTED_ACCOUNT_CREDENTIAL_TRANSACTION_OPTIONS } from "@/lib/oauth/connected-account-lock";
import { OAuthCallbackError } from "@/lib/oauth/errors";
import { prisma } from "@/lib/prisma";
import { decryptConnectedAccountSecrets, decryptTokenMetadata } from "@/lib/security/connected-account-secrets";
import { handleApiError, BadRequestError, ConflictError, NotFoundError, GoneError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";
import { isExternalRestSession, youtubeUnsupported } from "@/lib/youtube/api-access";

type PendingAccount = {
  id: string;
  name?: string | null;
  username?: string | null;
  profilePicture?: string | null;
  accessToken: string;
  slackMetadata?: { channelId: string; teamId: string; isPrivate: boolean; installerId?: string; botUserId: string };
};

type PendingData = {
  source?: "assistant_handoff";
  accounts: PendingAccount[];
  slack?: PendingSlackInstallation;
  scope?: string | null;
  workspaceId?: string;
  reconnectAccountId?: string;
  instagramViaFacebook?: boolean;
  instagramLoginSwitch?: { platformAccountId: string; updatedAt: string };
};

function assertPendingFacebookLoginAllowed(data: PendingData, platform: string) {
  if (
    data.instagramViaFacebook &&
    (platform !== "instagram" ||
      (!allowsNewInstagramFacebookConnections() && (!data.reconnectAccountId || data.instagramLoginSwitch)))
  )
    throw new BadRequestError("New Instagram connections through Facebook Login are disabled.");
}

function sanitizeAccounts(accounts: PendingAccount[]) {
  return accounts.map(({ id, name, username, profilePicture }) => ({
    id,
    name,
    username,
    profilePicture,
  }));
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const session = await requireAuth(_req, { action: "view_pending_social_accounts" });

    const pending = await prisma.pendingOAuthConnection.findFirst({
      where: {
        id,
        userId: session.user.id,
      },
    });

    if (!pending) {
      throw new NotFoundError(serverMessage("Pending connection not found"));
    }

    if (isExternalRestSession(session) && pending.platform === "youtube") youtubeUnsupported();
    if (!isSocialPlatformEnabled(pending.platform)) {
      throw new BadRequestError(serverMessage("Social platform is not enabled in this environment"));
    }

    if (pending.expiresAt && pending.expiresAt.getTime() < Date.now()) {
      await prisma.pendingOAuthConnection.delete({ where: { id: pending.id } });
      throw new GoneError(serverMessage("Pending connection expired"));
    }

    if (pending.platform === "discord") return await showDiscordChannels(_req, session, pending);
    const data = pending.data as PendingData;
    if (!data || !Array.isArray(data.accounts)) {
      throw new BadRequestError(serverMessage("Invalid pending connection data"));
    }

    assertPendingFacebookLoginAllowed(data, pending.platform);
    await workspaceConnections(session.user.id, data.workspaceId ?? null, true);
    const reconnect = data.reconnectAccountId
      ? await prisma.connectedAccount.findFirst({
          where: {
            id: data.reconnectAccountId,
            userId: session.user.id,
            workspaceId: data.workspaceId ?? null,
            platform: pending.platform,
          },
          select: { platformAccountId: true, tokenMetadata: true },
        })
      : null;
    let accounts: PendingAccount[] =
      pending.platform === "slack" ? await pendingSlackAccounts(data.slack) : data.accounts;
    let scheduledPostCount: number | undefined;
    if (data.reconnectAccountId) {
      if (!reconnect) throw new GoneError(serverMessage("Pending connection expired"));
      if (
        data.instagramViaFacebook &&
        !allowsNewInstagramFacebookConnections() &&
        !usesInstagramFacebookLogin(decryptTokenMetadata(reconnect.tokenMetadata))
      )
        throw new GoneError(serverMessage("Pending connection expired"));
      if (data.instagramLoginSwitch) {
        if (reconnect.platformAccountId !== data.instagramLoginSwitch.platformAccountId)
          throw new GoneError(serverMessage("Pending connection expired"));
        const impact = await getReconnectImpact(session.user.id, [data.reconnectAccountId]);
        scheduledPostCount = impact.get(data.reconnectAccountId) ?? 0;
      } else {
        accounts = accounts.filter((account) => account.id === reconnect.platformAccountId);
      }
      if (accounts.length === 0) throw new GoneError(serverMessage("Pending connection expired"));
    }
    return NextResponse.json({
      id: pending.id,
      platform: pending.platform,
      accounts: sanitizeAccounts(accounts),
      ...(pending.platform === "slack" && data.workspaceId && { workspaceId: data.workspaceId }),
      ...(data.instagramViaFacebook && { instagramViaFacebook: true }),
      ...(scheduledPostCount !== undefined && { scheduledPostCount }),
    });
  } catch (error) {
    return handleApiError(error, _req);
  }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  let measurementUserId: string | null = null;
  let measurementPlatform = "unknown";
  let source: "assistant_handoff" | undefined;
  try {
    const { id } = await params;
    const session = await requireAuth(req, { action: "connect_pending_social_accounts" });
    const body = await req.json();
    const selectedAccountIds = Array.isArray(body.selectedAccountIds) ? body.selectedAccountIds : [];

    if (selectedAccountIds.length === 0) {
      throw new BadRequestError(serverMessage("Select at least one account"));
    }

    const pending = await prisma.pendingOAuthConnection.findFirst({
      where: {
        id,
        userId: session.user.id,
      },
    });

    if (!pending) {
      throw new NotFoundError(serverMessage("Pending connection not found"));
    }

    if (isExternalRestSession(session) && pending.platform === "youtube") youtubeUnsupported();
    if (!isSocialPlatformEnabled(pending.platform)) {
      throw new BadRequestError(serverMessage("Social platform is not enabled in this environment"));
    }

    if (pending.expiresAt && pending.expiresAt.getTime() < Date.now()) {
      await prisma.pendingOAuthConnection.delete({ where: { id: pending.id } });
      throw new GoneError(serverMessage("Pending connection expired"));
    }

    if (pending.platform === "discord") {
      if (req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
        throw new BadRequestError("Expected a JSON request.");
      return await saveDiscordChannels(req, session, pending, selectedAccountIds);
    }
    const data = pending.data as PendingData;
    measurementUserId = session.user.id;
    measurementPlatform = pending.platform;
    source = data?.source;
    if (!data || !Array.isArray(data.accounts)) {
      throw new BadRequestError(serverMessage("Invalid pending connection data"));
    }

    assertPendingFacebookLoginAllowed(data, pending.platform);
    await workspaceConnections(session.user.id, data.workspaceId ?? null, true);
    if (data.reconnectAccountId && selectedAccountIds.length !== 1)
      throw new BadRequestError("Select the account to reconnect.");
    // Slack permissions may have changed since GET. Re-read shared channel memberships before saving.
    const available: PendingAccount[] =
      pending.platform === "slack" ? await pendingSlackAccounts(data.slack) : data.accounts;
    const selectedAccounts = available.filter((account) => selectedAccountIds.includes(account.id));
    if (pending.platform === "slack" && selectedAccounts.length !== selectedAccountIds.length)
      throw new GoneError(serverMessage("Pending connection expired"));
    if (selectedAccounts.length === 0) {
      throw new BadRequestError(serverMessage("Selected accounts not found"));
    }

    const scope = data.scope || null;

    await prisma.$transaction(async (tx) => {
      for (const account of selectedAccounts) {
        const displayName = account.name || account.username || account.id;
        const username = pending.platform === "instagram" ? account.username || null : null;

        await upsertConnectedAccount(
          {
            userId: session.user.id,
            workspaceId: data.workspaceId,
            reconnectAccountId: data.reconnectAccountId,
            platform: pending.platform,
            platformAccountId: account.id,
            ...(data.instagramLoginSwitch &&
              data.instagramLoginSwitch.platformAccountId !== account.id && {
                previousIdentity: {
                  platformAccountId: data.instagramLoginSwitch.platformAccountId,
                  updatedAt: new Date(data.instagramLoginSwitch.updatedAt),
                },
              }),
            accessToken: data.instagramViaFacebook
              ? decryptConnectedAccountSecrets({
                  accessToken: account.accessToken,
                  refreshToken: null,
                  tokenMetadata: null,
                }).accessToken
              : account.accessToken,
            ...(data.instagramViaFacebook && { tokenMetadata: { instagramLogin: "facebook" } }),
            ...(pending.platform === "slack" && account.slackMetadata && { tokenMetadata: account.slackMetadata }),
            refreshToken: null,
            expiresAt: null,
            scope,
            username,
            displayName,
            email: null,
            profilePicture: account.profilePicture || null,
          },
          tx,
        );
      }

      await tx.pendingOAuthConnection.delete({ where: { id: pending.id } });
    }, CONNECTED_ACCOUNT_CREDENTIAL_TRANSACTION_OPTIONS);

    await recordFunnelEvent(session.user.id, "social_connection_completed", {
      key: `pending:${pending.id}`,
      properties: { platform: pending.platform, source: data.source },
    });
    return NextResponse.json({
      success: true,
      count: selectedAccounts.length,
      source: data.source,
      workspaceId: data.workspaceId,
    });
  } catch (error) {
    if (measurementUserId)
      await recordFunnelEvent(measurementUserId, "social_connection_failed", {
        properties: { platform: measurementPlatform, source, reason: measurementFailure(error) },
      });
    if (error instanceof OAuthCallbackError && error.code === "reconnect_account_mismatch")
      return handleApiError(new ConflictError(error.message), req);
    if (error instanceof OAuthCallbackError && error.code === "profile_fetch_failed")
      return handleApiError(new GoneError(serverMessage("Pending connection expired")), req);
    return handleApiError(error, req);
  }
}
