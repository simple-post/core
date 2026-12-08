import type { NextRequest } from "next/server";

import { analyticsPosts } from "@/lib/post-analytics/http/posts";

export async function GET(request: NextRequest) {
  return analyticsPosts(request, false);
}
