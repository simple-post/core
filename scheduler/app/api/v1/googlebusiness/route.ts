import { type NextRequest, NextResponse } from "next/server";

import { googleBusinessHandoffSchema } from "@simple-post/sdk/googlebusiness";

import { googleBusinessLink } from "@/lib/googlebusiness/handoff";
import { requireAuth } from "@/lib/middleware/auth";
import { BadRequestError, handleApiError } from "@/lib/utils/errors";

export async function POST(request: NextRequest) {
  try {
    const session = await requireAuth(request);
    const input = googleBusinessHandoffSchema.safeParse(await request.json().catch(() => null));
    if (!input.success) throw new BadRequestError("Check the Google Business Profile action and draft.");
    return NextResponse.json(googleBusinessLink(session.user.id, input.data), {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    return handleApiError(error, request);
  }
}
