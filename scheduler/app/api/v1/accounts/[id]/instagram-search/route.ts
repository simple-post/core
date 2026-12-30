import { type NextRequest, NextResponse } from "next/server";

import { z } from "zod";

import { searchAccountInstagramTags } from "@/lib/accounts/instagram-tag-search";
import { requireBrowserSession } from "@/lib/middleware/auth";
import { handleApiError } from "@/lib/utils/errors";

const search = z.union([
  z.object({ kind: z.enum(["catalog", "inventory"]) }),
  z.object({
    kind: z.enum(["partner", "location", "product"]),
    q: z.string().trim().min(2).max(100),
    catalogId: z
      .string()
      .regex(/^\d{1,40}$/u)
      .optional(),
  }),
]);
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { user } = await requireBrowserSession(req);
    const { id } = await params;
    const input = search.parse(Object.fromEntries(req.nextUrl.searchParams));
    const { results, ...reason } = await searchAccountInstagramTags(
      user.id,
      id,
      input.kind,
      "q" in input ? input.q : "",
      input.kind === "product" ? input.catalogId : undefined,
    );
    const headers = { "Cache-Control": "private, no-store" };
    if (results !== null)
      return NextResponse.json(
        { results, ...("taggingUnavailable" in reason && reason.taggingUnavailable && { taggingUnavailable: true }) },
        { headers },
      );
    return NextResponse.json(reason, { headers, status: reason.reason === "permission" ? 403 : 502 });
  } catch (error) {
    return handleApiError(error, req);
  }
}
