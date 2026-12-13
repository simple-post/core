import type { NextRequest } from "next/server";

import { analyticsAccounts } from "@/lib/post-analytics/http/accounts";

export async function GET(request: NextRequest) {
  return analyticsAccounts(request, false);
}
