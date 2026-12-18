import { type NextRequest, NextResponse } from "next/server";

import { deleteCategory, updateCategory } from "@/lib/categories/service";
import { requireAuth } from "@/lib/middleware/auth";
import { requireBigBangScheduling } from "@/lib/scheduling/access";
import { handleApiError } from "@/lib/utils/errors";

export const dynamic = "force-dynamic";

// PATCH /api/v1/categories/[id] - Rename, recolor or reposition a category.
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const session = await requireAuth(req);
    await requireBigBangScheduling(session.user.id);
    const category = await updateCategory(session.user.id, id, await req.json());
    return NextResponse.json({ category });
  } catch (error) {
    return handleApiError(error, req);
  }
}

// DELETE /api/v1/categories/[id] - Posts become uncategorized; the category's slots are removed.
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const session = await requireAuth(req);
    await requireBigBangScheduling(session.user.id);
    await deleteCategory(session.user.id, id);
    return NextResponse.json({ success: true });
  } catch (error) {
    return handleApiError(error, req);
  }
}
