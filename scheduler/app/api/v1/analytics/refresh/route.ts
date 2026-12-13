import type { NextRequest } from "next/server";

import { analyticsRefresh } from "@/lib/post-analytics/http/refresh";

export async function POST(request: NextRequest) {
  return analyticsRefresh(request, false);
}
