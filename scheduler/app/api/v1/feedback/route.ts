import { type NextRequest, NextResponse } from "next/server";

import { submitFeedbackSchema } from "@/lib/feedback/schemas";
import { submitFeedback } from "@/lib/feedback/store";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { BadRequestError, handleApiError } from "@/lib/utils/errors";

export const dynamic = "force-dynamic";

/**
 * Signed-in web and native clients send prompt answers and support-form
 * messages here. Agents use the submit_feedback MCP tool instead.
 */
export async function POST(req: NextRequest) {
  try {
    const session = await requireBrowserSession(req);
    const body = await req.json().catch(() => {
      throw new BadRequestError();
    });
    const input = submitFeedbackSchema.parse(body);
    const result = await submitFeedback(session.user.id, input);
    return NextResponse.json({ ok: true, id: result.id }, { status: 201 });
  } catch (error) {
    return handleApiError(error, req);
  }
}
