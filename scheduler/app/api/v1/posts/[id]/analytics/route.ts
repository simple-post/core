import type { NextRequest } from "next/server";

import { postAnalytics } from "@/lib/post-analytics/http/post";

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return postAnalytics(request, false, id);
}
