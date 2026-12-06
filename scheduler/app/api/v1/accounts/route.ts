import { type NextRequest, NextResponse } from "next/server";

import { isPreviewOnlyTokenMetadata } from "@/lib/accounts/account-state";
import { listConnectionSummaries } from "@/lib/accounts/connection-summaries";
import { localeFromRequestHeaders } from "@/lib/i18n/locales";
import { requireBrowserSession, requireReadAuth } from "@/lib/middleware/auth";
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

    const locale = localeFromRequestHeaders(req.headers);
    const connections = await listConnectionSummaries(userId, workspaceId, locale);
    const connectedAccounts = connections.map(({ account, credentialStatus }) => {
      const { accessToken: _accessToken, refreshToken: _refreshToken, tokenMetadata, ...safeAccount } = account;
      return {
        ...safeAccount,
        ...(!canManage && { email: null, scope: null }),
        previewOnly: isPreviewOnlyTokenMetadata(tokenMetadata),
        credentialStatus,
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
