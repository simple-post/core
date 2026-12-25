import { type NextRequest, NextResponse } from "next/server";

import { requireBrowserSession } from "@/lib/middleware/auth";
import { importNativePosts, requireTrackableAccount } from "@/lib/native-posts/import";
import { BadRequestError, handleApiError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireBrowserSession(req);
    const { userId, workspaceId } = await workspaceConnections(
      session.user.id,
      req.nextUrl.searchParams.get("workspace"),
      true,
    );
    const { id } = await params;
    await requireTrackableAccount(userId, session.user.id, workspaceId, id);
    // Node can supply an empty stream for a bodyless POST.
    await req.body?.pipeTo(
      new WritableStream({
        write(chunk) {
          if (chunk.byteLength) throw new BadRequestError("This scan does not accept a request body.");
        },
      }),
    );
    const result = await importNativePosts(userId, workspaceId, id, "manual");
    return NextResponse.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return handleApiError(error, req);
  }
}
