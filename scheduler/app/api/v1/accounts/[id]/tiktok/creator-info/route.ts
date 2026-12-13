import { type NextRequest, NextResponse } from "next/server";

import { requireAuth, requireBrowserSession } from "@/lib/middleware/auth";
import { getAccountTikTokCreatorInfo } from "@/lib/tiktok/account-creator-info";
import { handleApiError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const workspaceId = request.nextUrl.searchParams.get("workspace");
    const session =
      workspaceId && !request.headers.has("authorization")
        ? await requireBrowserSession(request)
        : await requireAuth(request, {
            action: "load_tiktok_creator_info",
            connectedAccountId: id,
            platform: "tiktok",
          });
    const scope = workspaceId ? await workspaceConnections(session.user.id, workspaceId) : undefined;
    const creatorInfo = await getAccountTikTokCreatorInfo(scope?.userId ?? session.user.id, id, scope?.workspaceId);

    return NextResponse.json(
      { creatorInfo },
      {
        headers: {
          "Cache-Control": "private, no-store",
        },
      },
    );
  } catch (error) {
    return handleApiError(error, request);
  }
}
