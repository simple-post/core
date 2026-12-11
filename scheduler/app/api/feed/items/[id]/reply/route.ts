import { type NextRequest, NextResponse } from "next/server";

import { feedItemIdSchema, feedReplySchema } from "@/lib/feed/schemas";
import { replyToFeedItem } from "@/lib/feed/store";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { BadRequestError, handleApiError } from "@/lib/utils/errors";

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireBrowserSession(req);
    const { id } = await params;
    const body = feedReplySchema.parse(
      await req.json().catch(() => {
        throw new BadRequestError("Expected a comment JSON object.");
      }),
    );
    return NextResponse.json(await replyToFeedItem(session.user.id, feedItemIdSchema.parse(id), body));
  } catch (error) {
    return handleApiError(error, req);
  }
}
