import { type NextRequest, NextResponse } from "next/server";

import { isPreviewOnlyTokenMetadata } from "@/lib/accounts/account-state";
import { listConnectionSummaries } from "@/lib/accounts/connection-summaries";
import { usesInstagramFacebookLogin } from "@/lib/accounts/instagram-facebook";
import { getMentionLookupCapabilities } from "@/lib/accounts/mention-lookup-capabilities";
import { localeFromRequestHeaders } from "@/lib/i18n/locales";
import { allowedPlatforms } from "@/lib/import-external";
import { requireBrowserSession, requireReadAuth } from "@/lib/middleware/auth";
import { getNativeScanPolicy } from "@/lib/native-posts/policy";
import { allowedPlatforms as outboundPlatforms } from "@/lib/outbound-mentions";
import { prisma } from "@/lib/prisma";
import { handleApiError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";
import { isExternalRestSession } from "@/lib/youtube/api-access";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const requestedWorkspace = req.nextUrl.searchParams.get("workspace");
    const session =
      requestedWorkspace && !req.headers.has("authorization")
        ? await requireBrowserSession(req)
        : await requireReadAuth(req);

    const { userId, workspaceId, canManage, canEdit } = await workspaceConnections(session.user.id, requestedWorkspace);

    const locale = localeFromRequestHeaders(req.headers);
    const connections = await listConnectionSummaries(userId, workspaceId, locale, isExternalRestSession(session));
    const allowed = isExternalRestSession(session) ? [] : await allowedPlatforms(userId, session.user.id);
    const storedAccounts = connections.filter(({ account }) => allowed.includes(account.platform));
    const states =
      storedAccounts.length > 0
        ? await prisma.nativePostImport.findMany({
            where: { accountId: { in: storedAccounts.map(({ account }) => account.id) } },
            select: { accountId: true, enabledAt: true, lastError: true },
          })
        : [];
    const [policy, manualClock] =
      !req.headers.has("authorization") && storedAccounts.length > 0
        ? await Promise.all([
            getNativeScanPolicy(userId),
            canManage
              ? prisma.nativeScanClock.findUnique({
                  where: { userId_key: { userId, key: "manual" } },
                  select: { attemptedAt: true },
                })
              : null,
          ])
        : [null, null];
    const nativeTrackingPolicy = policy && {
      ...policy,
      manualAvailableAt: manualClock
        ? new Date(manualClock.attemptedAt.getTime() + 24 * 60 * 60_000).toISOString()
        : null,
    };
    const outboundAllowed = await outboundPlatforms(userId, session.user.id);
    const connectedAccounts = connections.map(({ account, credentialStatus }) => {
      const { accessToken: _accessToken, refreshToken: _refreshToken, tokenMetadata, ...safeAccount } = account;
      return {
        ...safeAccount,
        ...(nativeTrackingPolicy &&
          allowed.includes(account.platform) && {
            nativeTrackingPolicy,
            nativeTrackingEnabled: states.some((s) => s.accountId === account.id),
            nativeTrackingError: canManage ? states.find((s) => s.accountId === account.id)?.lastError : undefined,
          }),
        ...(!canManage && { email: null, scope: null }),
        previewOnly: isPreviewOnlyTokenMetadata(tokenMetadata),
        ...(account.platform === "instagram" &&
          usesInstagramFacebookLogin(tokenMetadata) && { instagramViaFacebook: true }),
        credentialStatus,
        outboundMentionsEnabled: outboundAllowed.includes(account.platform),
        ...(outboundAllowed.includes(account.platform) && getMentionLookupCapabilities(account, canEdit)),
      };
    });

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
