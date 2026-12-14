import { type NextRequest, NextResponse } from "next/server";

import * as z from "zod";

import { FEEDBACK_PROMPT_KEYS } from "@/lib/feedback/prompts";
import { nextPrompt } from "@/lib/feedback/store";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { handleApiError } from "@/lib/utils/errors";

export const dynamic = "force-dynamic";

const querySchema = z.object({
  keys: z
    .string()
    .transform((value) => value.split(",").filter(Boolean))
    .pipe(z.array(z.enum(FEEDBACK_PROMPT_KEYS)).min(1).max(FEEDBACK_PROMPT_KEYS.length)),
  moment: z.enum(["post_scheduled"]).optional(),
  platform: z
    .string()
    .regex(/^[a-z0-9_-]{1,40}$/)
    .optional(),
  errorCode: z.string().max(80).optional(),
});

/**
 * Which prompt, if any, the current screen may show. The client lists the keys
 * it can host in priority order; the server applies every rule and returns the
 * first eligible one with its answers and issue IDs, or `prompt: null`.
 */
export async function GET(req: NextRequest) {
  try {
    const session = await requireBrowserSession(req);
    const { keys, ...request } = querySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
    return NextResponse.json(
      { prompt: await nextPrompt(session.user.id, keys, request) },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return handleApiError(error, req);
  }
}
