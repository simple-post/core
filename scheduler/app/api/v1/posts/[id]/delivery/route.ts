import { type NextRequest, NextResponse } from "next/server";

import { z } from "zod";

import { requireAuth } from "@/lib/middleware/auth";
import { prisma } from "@/lib/prisma";
import { getTikTokAccountToken } from "@/lib/tiktok/account-creator-info";
import { ConflictError, ForbiddenError, handleApiError, NotFoundError } from "@/lib/utils/errors";
import { isExternalRestSession } from "@/lib/youtube/api-access";
import type { AccountResultsMap } from "@/types";

import type { Prisma } from "@prisma/client";

// Recheck an accepted TikTok job. Never take a provider job ID from the
// client or invoke the publishing path, even if the status request times out.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const session = await requireAuth(request);
    if (isExternalRestSession(session)) throw new ForbiddenError();
    const { accountId } = z.object({ accountId: z.string().min(1) }).parse(await request.json());
    const userId = session.user.id;
    const where = {
      id,
      userId,
      workspaceReviewId: null,
      accounts: { some: { id: accountId, userId, workspaceId: null, platform: "tiktok" } },
    };
    const post = await prisma.post.findFirst({ where, select: { accountResults: true, updatedAt: true } });
    const results = post?.accountResults as AccountResultsMap | null;
    const result = results?.[accountId];
    const job = result?.platformData?.publishId;
    if (
      !post ||
      !result?.success ||
      result.platform !== "tiktok" ||
      typeof job !== "string" ||
      result.platformData?.status !== "PROCESSING"
    )
      throw new NotFoundError();
    const token = await getTikTokAccountToken(userId, accountId, null);
    const response = await fetch("https://open.tiktokapis.com/v2/post/publish/status/fetch/", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ publish_id: job }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return NextResponse.json({ status: "unavailable" });
    const payload = await response.json();
    if (payload.error?.code && payload.error.code !== "ok") return NextResponse.json({ status: "unavailable" });
    const status = payload.data?.status;
    if (!["PUBLISH_COMPLETE", "FAILED", "SEND_TO_USER_INBOX"].includes(status))
      return NextResponse.json({ status: "PROCESSING" });
    const checked = {
      ...result,
      platformData: { ...result.platformData, status, checkedAt: new Date().toISOString() },
    };
    // Keep acceptance and the original checkpoint, including on asynchronous
    // rejection. A rejected upload must never silently become eligible for retry.
    const change = await prisma.post.updateMany({
      where: { ...where, updatedAt: post.updatedAt },
      data: { accountResults: { ...results, [accountId]: checked } as Prisma.InputJsonValue },
    });
    if (!change.count) throw new ConflictError();
    return NextResponse.json({ status });
  } catch (error) {
    return handleApiError(error, request);
  }
}
