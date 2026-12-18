import type { NextRequest } from "next/server";

import { sharedFile } from "@/lib/post-shares/preview";
import { fileResponse } from "@/lib/workspaces/file-response";
export async function GET(req: NextRequest) {
  try {
    return fileResponse(req, await sharedFile(req.nextUrl.searchParams));
  } catch {
    return new Response(null, { status: 404 });
  }
}
