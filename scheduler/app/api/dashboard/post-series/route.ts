import { type NextRequest, NextResponse } from "next/server";

import { serverMessage } from "@/lib/i18n/server";
import { requireAuth, requireBrowserSession } from "@/lib/middleware/auth";
import { deleteScheduledSeries, scheduledSeries } from "@/lib/posting/post-series";
import { BadRequestError, handleApiError, NotFoundError } from "@/lib/utils/errors";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const session = await requireBrowserSession(req);
    return NextResponse.json(
      { series: await scheduledSeries(session.user.id) },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return handleApiError(error, req);
  }
}

/** Deletes all scheduled posts of the series that `post` belongs to. */
export async function DELETE(req: NextRequest) {
  try {
    await requireBrowserSession(req);
    const session = await requireAuth(req);
    const postId = req.nextUrl.searchParams.get("post");
    if (!postId) throw new BadRequestError("Missing post");
    const deleted = await deleteScheduledSeries(session.user.id, postId);
    if (deleted === 0) throw new NotFoundError(serverMessage("Post not found"));
    return NextResponse.json({ deleted });
  } catch (error) {
    return handleApiError(error, req);
  }
}
