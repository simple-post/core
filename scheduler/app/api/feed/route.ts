import { type NextRequest, NextResponse } from "next/server";

import { feedItemIdSchema } from "@/lib/feed/schemas";
import { getFeed } from "@/lib/feed/store";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { handleApiError } from "@/lib/utils/errors";

export const dynamic = "force-dynamic";

/** Browser-only: agents add Feed posts through MCP, and only the signed-in user reads them. */
export async function GET(req: NextRequest) {
  try {
    const session = await requireBrowserSession(req);
    const after = req.nextUrl.searchParams.get("after");
    const limit = Number(req.nextUrl.searchParams.get("limit") ?? "") || undefined;
    return NextResponse.json(
      await getFeed(session.user.id, { after: after ? feedItemIdSchema.parse(after) : undefined, limit }),
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return handleApiError(error, req);
  }
}
