import { type NextRequest, NextResponse } from "next/server";

import { isPreviewOnlyTokenMetadata } from "@/lib/accounts/account-state";
import { getReconnectImpact } from "@/lib/accounts/reconnect-impact";
import { localeFromRequestHeaders } from "@/lib/i18n/locales";
import { credentialStatusDisplay } from "@/lib/i18n/validation-display";
import { requireBrowserSession, requireReadAuth } from "@/lib/middleware/auth";
import { getNativeScanPolicy } from "@/lib/native-posts/policy";
import { getConnectedAccountCredentialStatus } from "@/lib/oauth/credential-health";
import { prisma } from "@/lib/prisma";
import { decryptConnectedAccountSecrets } from "@/lib/security/connected-account-secrets";
import { handleApiError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const requestedWorkspace = req.nextUrl.searchParams.get("workspace");
    const session =
      requestedWorkspace && !req.headers.has("authorization")
        ? await requireBrowserSession(req)
        : await requireReadAuth(req);

    const { userId, workspaceId, canManage } = await workspaceConnections(session.user.id, requestedWorkspace);

    // Fetch user's connected social media accounts (for posting)
    const storedAccounts = await prisma.connectedAccount.findMany({
      where: {
        userId,
        workspaceId,
      },
      include: { nativePostImport: { select: { enabledAt: true, lastError: true } } },
      orderBy: {
        createdAt: "desc",
      },
    });
    // Only browser owners have scan controls. Read the shared clock once for all their account cards.
    const [policy, manualClock] =
      canManage && !req.headers.has("authorization") && storedAccounts.length > 0
        ? await Promise.all([
            getNativeScanPolicy(userId),
            prisma.nativeScanClock.findUnique({
              where: { userId_key: { userId, key: "manual" } },
              select: { attemptedAt: true },
            }),
          ])
        : [null, null];
    const nativeTrackingPolicy = policy && {
      ...policy,
      manualAvailableAt: manualClock
        ? new Date(manualClock.attemptedAt.getTime() + 24 * 60 * 60_000).toISOString()
        : null,
    };
    const locale = localeFromRequestHeaders(req.headers);
    const connectedAccounts = storedAccounts.map((storedAccount) => {
      const { nativePostImport, ...credentials } = storedAccount;
      const account = decryptConnectedAccountSecrets(credentials);
      const { accessToken: _accessToken, refreshToken: _refreshToken, tokenMetadata, ...safeAccount } = account;
      const previewOnly = isPreviewOnlyTokenMetadata(tokenMetadata);

      return {
        ...safeAccount,
        ...(!canManage && { email: null, scope: null }),
        previewOnly,
        ...(nativeTrackingPolicy && { nativeTrackingPolicy }),
        nativeTrackingEnabled: Boolean(nativePostImport?.enabledAt),
        ...(nativePostImport?.lastError && { nativeTrackingError: nativePostImport.lastError }),
        credentialStatus: credentialStatusDisplay(getConnectedAccountCredentialStatus(account), locale),
      };
    });
    const reconnectImpact = await getReconnectImpact(
      userId,
      connectedAccounts
        .filter((account) => account.credentialStatus.state === "reauth_required")
        .map((account) => account.id),
    );
    for (const account of connectedAccounts) {
      if (reconnectImpact.has(account.id))
        account.credentialStatus.affectedQueuedPosts = reconnectImpact.get(account.id);
    }

    return NextResponse.json(
      { accounts: connectedAccounts },
      {
        headers: {
          "Cache-Control": "private, no-store",
        },
      },
    );
  } catch (error) {
    return handleApiError(error, req);
  }
}
