import type { NextRequest } from "next/server";

import { sharedAvatar, sharedFile } from "@/lib/post-shares/preview";
import { fileResponse } from "@/lib/workspaces/file-response";
export async function GET(req: NextRequest) {
  try {
    if (req.nextUrl.searchParams.has("account")) return await sharedAvatar(req.nextUrl.searchParams);
    return fileResponse(req, await sharedFile(req.nextUrl.searchParams));
  } catch {
    return new Response(null, { status: 404 });
  }
}
