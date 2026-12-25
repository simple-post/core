import { type NextRequest, NextResponse } from "next/server";

import { z } from "zod";

import { withoutYouTube, youtubeMcpHint } from "@/lib/mcp/youtube-access";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { handleApiError } from "@/lib/utils/errors";

const targets = z.object({ accountIds: z.array(z.string().min(1)).min(1) });

// Old IDs can survive in an agent's conversation after a channel is hidden.
// Only echo the caller's remaining IDs. Never return channel records.
export async function POST(req: NextRequest) {
  try {
    const { user } = await requireBrowserSession(req);
    const input = targets.parse(await req.json());
    const skipped = await withoutYouTube(user.id, input);
    return NextResponse.json({ ...input, ...(skipped && { notice: youtubeMcpHint }) });
  } catch (error) {
    return handleApiError(error, req);
  }
}
