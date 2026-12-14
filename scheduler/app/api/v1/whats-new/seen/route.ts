import { type NextRequest, NextResponse } from "next/server";

import { requireBrowserSession } from "@/lib/middleware/auth";
import { handleApiError } from "@/lib/utils/errors";
import { markWhatsNewSeen } from "@/lib/whats-new/store";

/** Opening the What's New panel (web or native) marks everything up to now as read. Agents use whats_new. */
export async function POST(req: NextRequest) {
  try {
    const session = await requireBrowserSession(req);
    return NextResponse.json(await markWhatsNewSeen(session.user.id, "web"));
  } catch (error) {
    return handleApiError(error, req);
  }
}
