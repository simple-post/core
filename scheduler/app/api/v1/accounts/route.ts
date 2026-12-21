import { type NextRequest, NextResponse } from "next/server";

import { isPreviewOnlyTokenMetadata } from "@/lib/accounts/account-state";
import { listConnectionSummaries } from "@/lib/accounts/connection-summaries";
import { usesInstagramFacebookLogin } from "@/lib/accounts/instagram-facebook";
import { getMentionLookupCapabilities } from "@/lib/accounts/mention-lookup-capabilities";
import { localeFromRequestHeaders } from "@/lib/i18n/locales";
import { requireBrowserSession, requireReadAuth } from "@/lib/middleware/auth";
import { allowedPlatforms } from "@/lib/outbound-mentions";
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
    const allowed = await allowedPlatforms(userId, session.user.id);
    const connectedAccounts = connections.map(({ account, credentialStatus }) => {
      const { accessToken: _accessToken, refreshToken: _refreshToken, tokenMetadata, ...safeAccount } = account;
      return {
        ...safeAccount,
        ...(!canManage && { email: null, scope: null }),
        previewOnly: isPreviewOnlyTokenMetadata(tokenMetadata),
        ...(account.platform === "instagram" &&
          usesInstagramFacebookLogin(tokenMetadata) && { instagramViaFacebook: true }),
        credentialStatus,
        outboundMentionsEnabled: allowed.includes(account.platform),
        ...(allowed.includes(account.platform) && getMentionLookupCapabilities(account, canEdit)),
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
