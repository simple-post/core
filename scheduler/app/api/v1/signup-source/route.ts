import { type NextRequest, NextResponse } from "next/server";

import { canAnswerSignupSource, isSignupSourceAnswer } from "@/lib/analytics/signup-source";
import { env } from "@/lib/env";
import { serverMessage } from "@/lib/i18n/server";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { hasAllowedOrigin } from "@/lib/middleware/origin";
import { prisma } from "@/lib/prisma";
import { BadRequestError, ForbiddenError, handleApiError } from "@/lib/utils/errors";

export const dynamic = "force-dynamic";

const privateResponse = { headers: { "Cache-Control": "private, no-store" } };

/** Whether to show the optional signup question. Hosted app only; the answer is never returned. */
export async function GET(req: NextRequest) {
  try {
    const { user } = await requireBrowserSession(req);
    if (env.SELF_HOSTED || !canAnswerSignupSource(user.createdAt))
      return NextResponse.json({ ask: false }, privateResponse);
    const account = await prisma.user.findUnique({ where: { id: user.id }, select: { signupSource: true } });
    return NextResponse.json({ ask: account?.signupSource === null }, privateResponse);
  } catch (error) {
    return handleApiError(error, req);
  }
}

export async function PUT(req: NextRequest) {
  try {
    if (env.SELF_HOSTED || !hasAllowedOrigin(req)) throw new ForbiddenError();
    const { user } = await requireBrowserSession(req);
    if (!canAnswerSignupSource(user.createdAt)) throw new ForbiddenError();
    const body: unknown = await req.json().catch(() => null);
    const source = body && typeof body === "object" && "source" in body ? body.source : undefined;
    if (!isSignupSourceAnswer(source)) throw new BadRequestError(serverMessage("Invalid request"));
    await prisma.user.update({ where: { id: user.id }, data: { signupSource: source } });
    return NextResponse.json({ saved: true }, privateResponse);
  } catch (error) {
    return handleApiError(error, req);
  }
}
