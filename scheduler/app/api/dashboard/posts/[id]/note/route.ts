import { randomUUID } from "node:crypto";

import { type NextRequest, NextResponse } from "next/server";

import { z } from "zod";

import { assertActiveSubscription } from "@/lib/billing/subscriptions";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { personalPostScope } from "@/lib/native-posts/personal";
import { prisma } from "@/lib/prisma";
import { ForbiddenError, handleApiError, NotFoundError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";

const input = z.object({ body: z.string().trim().max(4000), version: z.string().min(1).nullable() });
const select = { body: true, version: true };
type Context = { params: Promise<{ id: string }> };

async function target(req: NextRequest, context: Context, write: boolean) {
  const { user } = await requireBrowserSession(req);

  const { id } = await context.params;
  const workspaceId = req.nextUrl.searchParams.get("workspace");
  if (workspaceId) {
    const { canEdit, userId } = await workspaceConnections(user.id, workspaceId);
    if (write && !canEdit) throw new ForbiddenError();
    await assertActiveSubscription(userId, { action: "post_note" }, { allowExpiredTrialRead: !write });
    if (!(await prisma.teamPost.findFirst({ where: { id, workspaceId }, select: { id: true } })))
      throw new NotFoundError();
    return { teamPostId: id };
  }
  await assertActiveSubscription(user.id, { action: "post_note" }, { allowExpiredTrialRead: !write });
  if (
    !(await prisma.post.findFirst({
      where: { id, userId: user.id, workspaceReviewId: null, ...personalPostScope },
      select: { id: true },
    }))
  )
    throw new NotFoundError();
  return { postId: id };
}

export async function GET(req: NextRequest, context: Context) {
  try {
    const where = await target(req, context, false);
    const note = await prisma.postNote.findUnique({ where, select });
    return NextResponse.json(note ?? { body: "", version: null }, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    return handleApiError(error, req);
  }
}

export async function PUT(req: NextRequest, context: Context) {
  try {
    const where = await target(req, context, true);
    const { body, version } = input.parse(await req.json());
    if (!body && version === null) return NextResponse.json({ body, version });
    const next = randomUUID();
    const result =
      version === null
        ? await prisma.postNote.createMany({ data: [{ ...where, body, version: next }], skipDuplicates: true })
        : body
          ? await prisma.postNote.updateMany({ where: { ...where, version }, data: { body, version: next } })
          : await prisma.postNote.deleteMany({ where: { ...where, version } });
    if (!result.count) return NextResponse.json({ conflict: true }, { status: 409 });
    return NextResponse.json({ body, version: body ? next : null });
  } catch (error) {
    return handleApiError(error, req);
  }
}
