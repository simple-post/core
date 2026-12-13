import type { NextRequest } from "next/server";

import { listPosts } from "@/lib/posting/list-posts-http";

export async function GET(req: NextRequest) {
  return listPosts(req, true);
}
