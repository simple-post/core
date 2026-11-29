import { type NextRequest, NextResponse } from "next/server";

import { disconnectAccount } from "@/lib/accounts/disconnect";
import { localeFromRequestHeaders } from "@/lib/i18n/locales";
import { createServerCopy } from "@/lib/i18n/server";
import { requireAuth } from "@/lib/middleware/auth";
import { handleApiError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const session = await requireAuth(request, { action: "disconnect_social_account", connectedAccountId: id });

    const { workspaceId } = await workspaceConnections(
      session.user.id,
      request.nextUrl.searchParams.get("workspace"),
      true,
    );

    await disconnectAccount(session.user.id, workspaceId, id);

    const copy = createServerCopy(localeFromRequestHeaders(request.headers));
    return NextResponse.json({ success: true, message: copy("Account disconnected successfully") });
  } catch (error) {
    return handleApiError(error, request);
  }
}
