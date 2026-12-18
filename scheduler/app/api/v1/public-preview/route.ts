import { NextResponse, type NextRequest } from "next/server";

import { readPreview } from "@/lib/post-shares/preview";
import { publicRequest, respond } from "@/lib/post-shares/service";
import { ApiError } from "@/lib/utils/errors";
export async function POST(req: NextRequest) {
  try {
    if (Number(req.headers.get("content-length")) > 32_768) return new Response(null, { status: 413 });
    const request = publicRequest.safeParse(await req.json().catch(() => null));
    if (!request.success) return new Response(null, { status: 400 });
    const { token, action } = request.data;
    if (action) {
      await respond(token, action);
      return new Response(null, { status: 204 });
    }
    return NextResponse.json(await readPreview(token), { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return new Response(null, { status: error instanceof ApiError ? error.statusCode : 500 });
  }
}
