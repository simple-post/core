import { type NextRequest, NextResponse } from "next/server";

import { feedItemIdSchema, feedLikeSchema } from "@/lib/feed/schemas";
import { likeFeedItem } from "@/lib/feed/store";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { BadRequestError, handleApiError } from "@/lib/utils/errors";

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireBrowserSession(req);
    const { id } = await params;
    const { accountId } = feedLikeSchema.parse(
      await req.json().catch(() => {
        throw new BadRequestError("Expected a like JSON object.");
      }),
    );
    return NextResponse.json(await likeFeedItem(session.user.id, feedItemIdSchema.parse(id), accountId));
  } catch (error) {
    return handleApiError(error, req);
  }
}
