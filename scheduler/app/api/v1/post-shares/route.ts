import { type NextRequest, NextResponse } from "next/server";

import { requireBrowserSession } from "@/lib/middleware/auth";
import { manageShares } from "@/lib/post-shares/service";
import { handleApiError } from "@/lib/utils/errors";

export async function POST(req: NextRequest) {
  try {
    const { user } = await requireBrowserSession(req);
    return NextResponse.json(await manageShares(user.id, await req.json()), {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    return handleApiError(error, req);
  }
}
