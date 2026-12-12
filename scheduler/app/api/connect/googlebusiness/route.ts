import { type NextRequest, NextResponse } from "next/server";

import { googleBusinessDraft } from "@/lib/googlebusiness/handoff";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { handleApiError } from "@/lib/utils/errors";

export async function POST(request: NextRequest) {
  try {
    const session = await requireBrowserSession(request);
    const draft = googleBusinessDraft(session.user.id, await request.json().catch(() => null));
    return NextResponse.json(draft, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return handleApiError(error, request);
  }
}
