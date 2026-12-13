import { type NextRequest, NextResponse } from "next/server";

import { feedItemIdSchema } from "@/lib/feed/schemas";
import { markFeedItemSeen } from "@/lib/feed/store";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { handleApiError } from "@/lib/utils/errors";

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireBrowserSession(req);
    const { id } = await params;
    return NextResponse.json(await markFeedItemSeen(session.user.id, feedItemIdSchema.parse(id)));
  } catch (error) {
    return handleApiError(error, req);
  }
}
