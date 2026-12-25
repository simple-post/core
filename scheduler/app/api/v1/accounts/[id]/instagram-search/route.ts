import { type NextRequest, NextResponse } from "next/server";

import { z } from "zod";

import { searchAccountInstagramTags } from "@/lib/accounts/instagram-tag-search";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { handleApiError } from "@/lib/utils/errors";

const search = z.object({ kind: z.enum(["partner", "location", "product"]), q: z.string().trim().min(2).max(100) });
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { user } = await requireBrowserSession(req);
    const { id } = await params;
    const { kind, q } = search.parse(Object.fromEntries(req.nextUrl.searchParams));
    const { results, ...reason } = await searchAccountInstagramTags(user.id, id, kind, q);
    return results
      ? NextResponse.json({ results }, { headers: { "Cache-Control": "private, no-store" } })
      : NextResponse.json(reason, { status: 502 });
  } catch (error) {
    return handleApiError(error, req);
  }
}
