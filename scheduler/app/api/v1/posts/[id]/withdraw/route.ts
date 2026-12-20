import { type NextRequest, NextResponse } from "next/server";

import { z } from "zod";

import { serverMessage } from "@/lib/i18n/server";
import { requireAuth } from "@/lib/middleware/auth";
import { prisma } from "@/lib/prisma";
import { ConflictError, ForbiddenError, handleApiError } from "@/lib/utils/errors";
import { isExternalRestSession } from "@/lib/youtube/api-access";

const requestSchema = z.object({ expectedUpdatedAt: z.string().datetime() });

// The worker claims only scheduled posts. One conditional write wins, without
// replacing content, validating stale credentials, or clearing partial receipts.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const session = await requireAuth(req);
    if (isExternalRestSession(session)) throw new ForbiddenError();
    const { expectedUpdatedAt } = requestSchema.parse(await req.json());
    await prisma.$transaction(async (tx) => {
      const result = await tx.post.updateMany({
        where: {
          id,
          userId: session.user.id,
          workspaceReviewId: null,
          status: "scheduled",
          firstCommentStatus: { not: "pending" },
          repostStatus: { not: "pending" },
          updatedAt: new Date(expectedUpdatedAt),
        },
        data: {
          status: "draft",
          scheduledFor: null,
          firstCommentDueAt: null,
          repostDueAt: null,
        },
      });
      if (result.count !== 1)
        throw new ConflictError(serverMessage("This post changed. Reload it before saving or publishing."));
      await tx.post.updateMany({
        where: { id, firstCommentStatus: "scheduled" },
        data: { firstCommentStatus: "not_applicable" },
      });
      await tx.post.updateMany({ where: { id, repostStatus: "scheduled" }, data: { repostStatus: "not_applicable" } });
      // Only the queue is cleared. Keep account results and checkpoints for
      // deduplication if the draft is later published.
      await tx.postAccountSchedule.deleteMany({ where: { postId: id } });
    });
    return NextResponse.json({ status: "draft" });
  } catch (error) {
    return handleApiError(error, req);
  }
}
