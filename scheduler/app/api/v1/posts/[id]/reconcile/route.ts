import { NextResponse, type NextRequest } from "next/server";

import { serverMessage } from "@/lib/i18n/server";
import { requireAuth } from "@/lib/middleware/auth";
import { reconciliationSchema, reconcilePublish } from "@/lib/posting/reconciliation";
import { prisma } from "@/lib/prisma";
import { handleApiError, NotFoundError } from "@/lib/utils/errors";

type Context = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Context) {
  try {
    const { id } = await params;
    const session = await requireAuth(req, { postId: id });
    const post = await prisma.post.findFirst({ where: { id, userId: session.user.id }, select: { id: true } });
    if (!post) throw new NotFoundError(serverMessage("Post not found"));
    const checkpoints = await prisma.publishCheckpoint.findMany({
      where: { postId: id },
      select: { accountId: true, operation: true, segment: true, state: true, updatedAt: true, result: true },
      orderBy: [{ accountId: "asc" }, { segment: "asc" }],
    });
    return NextResponse.json({ checkpoints });
  } catch (error) {
    return handleApiError(error, req);
  }
}

export async function POST(req: NextRequest, { params }: Context) {
  try {
    const { id } = await params;
    const session = await requireAuth(req, { postId: id });
    await reconcilePublish(session.user.id, id, reconciliationSchema.parse(await req.json()));
    return NextResponse.json({ success: true });
  } catch (error) {
    return handleApiError(error, req);
  }
}
