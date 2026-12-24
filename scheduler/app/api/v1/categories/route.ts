import { type NextRequest, NextResponse } from "next/server";

import { createCategory, listCategories } from "@/lib/categories/service";
import { requireBigBangScheduling } from "@/lib/scheduling/access";
import { requireSchedulingSession } from "@/lib/scheduling/request-auth";
import { handleApiError } from "@/lib/utils/errors";

export const dynamic = "force-dynamic";

function workspaceParam(req: NextRequest): string | null {
  return new URL(req.url).searchParams.get("workspace") || null;
}

// GET /api/v1/categories[?workspace=<id>] - Post categories of the Personal or a team workspace (BIGBANG).
export async function GET(req: NextRequest) {
  try {
    const workspaceId = workspaceParam(req);
    const session = await requireSchedulingSession(req, workspaceId);
    await requireBigBangScheduling(session.user.id);
    const categories = await listCategories(session.user.id, workspaceId, { includePostCounts: true });
    return NextResponse.json({ categories });
  } catch (error) {
    return handleApiError(error, req);
  }
}

// POST /api/v1/categories[?workspace=<id>] - Create a category (workspace Admin for team workspaces).
export async function POST(req: NextRequest) {
  try {
    const workspaceId = workspaceParam(req);
    const session = await requireSchedulingSession(req, workspaceId);
    await requireBigBangScheduling(session.user.id);
    const category = await createCategory(session.user.id, workspaceId, await req.json());
    return NextResponse.json({ category }, { status: 201 });
  } catch (error) {
    return handleApiError(error, req);
  }
}
