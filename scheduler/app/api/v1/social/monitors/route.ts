import { type NextRequest, NextResponse } from "next/server";

import { requireEngagement } from "@/lib/engagement";
import { requireReadAuth, requireAuth } from "@/lib/middleware/auth";
import { monitorCommand, monitors } from "@/lib/social/monitors";
import { handleApiError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";
import { isExternalRestSession } from "@/lib/youtube/api-access";
async function route(req: NextRequest) {
  try {
    const read = req.method === "GET";
    const session = read ? await requireReadAuth(req) : await requireAuth(req);
    const { userId, workspaceId } = await workspaceConnections(
      session.user.id,
      req.nextUrl.searchParams.get("workspace"),
      !read,
    );
    await requireEngagement(userId, session.user.id);
    const input = monitorCommand.parse(read ? { action: "list" } : await req.json().catch(() => null));
    const result = await monitors(
      { userId, workspaceId, actorId: session.user.id, external: isExternalRestSession(session) },
      input,
    );
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleApiError(error, req);
  }
}
export { route as GET, route as POST };
