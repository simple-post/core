import { type NextRequest, NextResponse } from "next/server";

import * as z from "zod";

import { FEEDBACK_PROMPT_KEYS } from "@/lib/feedback/prompts";
import { recordPromptDismissed } from "@/lib/feedback/store";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { handleApiError } from "@/lib/utils/errors";

export async function POST(req: NextRequest, { params }: { params: Promise<{ key: string }> }) {
  try {
    const session = await requireBrowserSession(req);
    const { key: rawKey } = await params;
    const key = z.enum(FEEDBACK_PROMPT_KEYS).parse(rawKey);
    await recordPromptDismissed(session.user.id, key);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleApiError(error, req);
  }
}
