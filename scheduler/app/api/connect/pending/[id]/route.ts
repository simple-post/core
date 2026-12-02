import { type NextRequest, NextResponse } from "next/server";

import { measurementFailure, recordFunnelEvent } from "@/lib/analytics/events";
import { isSocialPlatformEnabled } from "@/lib/config";
import { serverMessage } from "@/lib/i18n/server";
import { requireAuth } from "@/lib/middleware/auth";
import { upsertConnectedAccount } from "@/lib/oauth";
import { CONNECTED_ACCOUNT_CREDENTIAL_TRANSACTION_OPTIONS } from "@/lib/oauth/connected-account-lock";
import { prisma } from "@/lib/prisma";
import { decryptConnectedAccountSecrets } from "@/lib/security/connected-account-secrets";
import { handleApiError, BadRequestError, NotFoundError, GoneError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";

import type { Prisma } from "@prisma/client";

type PendingAccount = {
  id: string;
  name?: string | null;
  username?: string | null;
  profilePicture?: string | null;
  accessToken: string;
  refreshToken?: string | null;
  expiresAt?: string | null;
  email?: string | null;
  tokenMetadata?: Prisma.JsonValue | null;
  accountType?: string;
};

type PendingData = {
  source?: "assistant_handoff";
  accounts: PendingAccount[];
  scope?: string | null;
  warning?: string;
  workspaceId?: string;
  reconnectAccountId?: string;
};

function sanitizeAccounts(accounts: PendingAccount[]) {
  return accounts.map(({ id, name, username, profilePicture, accountType }) => ({
    id,
    name,
    username,
    profilePicture,
    accountType,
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

    if (!isSocialPlatformEnabled(pending.platform)) {
      throw new BadRequestError(serverMessage("Social platform is not enabled in this environment"));
    }

    if (pending.expiresAt && pending.expiresAt.getTime() < Date.now()) {
      await prisma.pendingOAuthConnection.delete({ where: { id: pending.id } });
      throw new GoneError(serverMessage("Pending connection expired"));
    }

    const data = pending.data as PendingData;
    if (!data || !Array.isArray(data.accounts)) {
      throw new BadRequestError(serverMessage("Invalid pending connection data"));
    }

    await workspaceConnections(session.user.id, data.workspaceId ?? null, true);
    const reconnect = data.reconnectAccountId
      ? await prisma.connectedAccount.findFirst({
          where: { id: data.reconnectAccountId, userId: session.user.id, workspaceId: data.workspaceId ?? null },
          select: { platformAccountId: true },
        })
      : null;
    const accounts = data.reconnectAccountId
      ? data.accounts.filter((account) => account.id === reconnect?.platformAccountId)
      : data.accounts;
    if (data.reconnectAccountId && accounts.length === 0)
      throw new GoneError(serverMessage("Pending connection expired"));
    return NextResponse.json({
      id: pending.id,
      platform: pending.platform,
      accounts: sanitizeAccounts(accounts),
      warning: data.warning,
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

    if (!isSocialPlatformEnabled(pending.platform)) {
      throw new BadRequestError(serverMessage("Social platform is not enabled in this environment"));
    }

    if (pending.expiresAt && pending.expiresAt.getTime() < Date.now()) {
      await prisma.pendingOAuthConnection.delete({ where: { id: pending.id } });
      throw new GoneError(serverMessage("Pending connection expired"));
    }

    const data = pending.data as PendingData;
    measurementUserId = session.user.id;
    measurementPlatform = pending.platform;
    source = data?.source;
    if (!data || !Array.isArray(data.accounts)) {
      throw new BadRequestError(serverMessage("Invalid pending connection data"));
    }

    await workspaceConnections(session.user.id, data.workspaceId ?? null, true);
    if (data.reconnectAccountId && selectedAccountIds.length !== 1)
      throw new BadRequestError("Select the account to reconnect.");
    const selectedAccounts = data.accounts.filter((account) => selectedAccountIds.includes(account.id));
    if (
      selectedAccounts.length === 0 ||
      selectedAccountIds.some(
        (id: unknown) => typeof id !== "string" || !data.accounts.some((account) => account.id === id),
      )
    ) {
      throw new BadRequestError(serverMessage("Selected accounts not found"));
    }

    const scope = data.scope || null;

    await prisma.$transaction(async (tx) => {
      for (const account of selectedAccounts) {
        const displayName = account.name || account.username || account.id;
        const username =
          pending.platform === "instagram" || pending.platform === "linkedin" ? account.username || null : null;
        const credentials =
          pending.platform === "linkedin"
            ? decryptConnectedAccountSecrets({
                ...account,
                refreshToken: account.refreshToken ?? null,
                tokenMetadata: account.tokenMetadata ?? null,
              })
            : account;

        await upsertConnectedAccount(
          {
            userId: session.user.id,
            workspaceId: data.workspaceId,
            reconnectAccountId: data.reconnectAccountId,
            platform: pending.platform,
            platformAccountId: account.id,
            accessToken: credentials.accessToken,
            refreshToken: credentials.refreshToken ?? null,
            expiresAt: account.expiresAt ? new Date(account.expiresAt) : null,
            scope,
            username,
            displayName,
            email: account.email ?? null,
            profilePicture: account.profilePicture || null,
            tokenMetadata:
              credentials.tokenMetadata == null ? undefined : (credentials.tokenMetadata as Prisma.InputJsonValue),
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
    return handleApiError(error, req);
  }
}
