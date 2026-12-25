import { type NextRequest, NextResponse } from "next/server";

import { notifyOperatorOfAccountDeletion } from "@/lib/auth/account-deletion-alert";
import { isTestUserEmail } from "@/lib/auth/test-users";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { hasAllowedOrigin } from "@/lib/middleware/origin";
import { prisma } from "@/lib/prisma";
import { BadRequestError, ForbiddenError, handleApiError } from "@/lib/utils/errors";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

async function status(userId: string) {
  const [request, ownedWorkspaces] = await Promise.all([
    prisma.accountDeletionRequest.findUnique({
      where: { userId },
      select: { requestedAt: true, startedAt: true },
    }),
    prisma.teamWorkspace.count({ where: { creatorId: userId } }),
  ]);
  return NextResponse.json({ request, ownedWorkspaces }, { headers });
}

export async function GET(req: NextRequest) {
  try {
    const { user } = await requireBrowserSession(req);
    return await status(user.id);
  } catch (error) {
    return handleApiError(error, req);
  }
}

export async function POST(req: NextRequest) {
  try {
    if (!hasAllowedOrigin(req)) throw new ForbiddenError();
    const { user } = await requireBrowserSession(req);
    const body = await req.json().catch(() => null);
    if (body?.confirmed !== true) throw new BadRequestError("Confirm that you want to delete your account.");
    const [created] = await prisma.accountDeletionRequest.createManyAndReturn({
      data: [{ userId: user.id }],
      skipDuplicates: true,
      select: { id: true, requestedAt: true },
    });
    // The shared App Review account never enters the operator queue.
    if (created && !isTestUserEmail(user.email)) notifyOperatorOfAccountDeletion(created);
    return await status(user.id);
  } catch (error) {
    return handleApiError(error, req);
  }
}

export async function DELETE(req: NextRequest) {
  try {
    if (!hasAllowedOrigin(req)) throw new ForbiddenError();
    const { user } = await requireBrowserSession(req);
    await prisma.accountDeletionRequest.deleteMany({ where: { userId: user.id, startedAt: null } });
    return await status(user.id);
  } catch (error) {
    return handleApiError(error, req);
  }
}
