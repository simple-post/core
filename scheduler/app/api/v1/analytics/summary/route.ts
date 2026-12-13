import type { NextRequest } from "next/server";

import { analyticsSummary } from "@/lib/post-analytics/http/summary";

export async function GET(request: NextRequest) {
  return analyticsSummary(request, false);
}
