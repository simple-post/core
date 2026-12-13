import { type NextRequest, NextResponse } from "next/server";

import { requireFeed } from "@/lib/features";
import { unreadFeedCount } from "@/lib/feed/store";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { handleApiError } from "@/lib/utils/errors";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const session = await requireBrowserSession(req);
    await requireFeed(session.user.id);
    return NextResponse.json(
      { unreadCount: await unreadFeedCount(session.user.id) },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return handleApiError(error, req);
  }
}
