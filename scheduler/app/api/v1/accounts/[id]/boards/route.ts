import { type NextRequest, NextResponse } from "next/server";

import { requireAuth, requireBrowserSession } from "@/lib/middleware/auth";
import { listPinterestBoards } from "@/lib/pinterest/boards";
import { handleApiError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const workspaceId = request.nextUrl.searchParams.get("workspace");
    const session =
      workspaceId && !request.headers.has("authorization")
        ? await requireBrowserSession(request)
        : await requireAuth(request, { action: "list_social_account_boards", connectedAccountId: id });
    const scope = workspaceId ? await workspaceConnections(session.user.id, workspaceId) : undefined;

    const boards = await listPinterestBoards(scope?.userId ?? session.user.id, id, scope?.workspaceId);
    return NextResponse.json({ boards });
  } catch (error) {
    return handleApiError(error, request);
  }
}
