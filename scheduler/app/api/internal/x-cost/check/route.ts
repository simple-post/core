import { timingSafeEqual } from "node:crypto";

import { type NextRequest, NextResponse } from "next/server";

import { checkXCostStopRule } from "@/lib/analytics/x-cost";
import { env } from "@/lib/env";
import { createLogger } from "@/lib/logger";

const log = createLogger("api:internal:x-cost");
export const dynamic = "force-dynamic";

/** Call once a day from the same cron that triggers the other internal jobs. */
export async function POST(req: NextRequest) {
  if (env.SELF_HOSTED) return new NextResponse(null, { status: 404 });
  const [scheme, token] = (req.headers.get("authorization") || "").split(" ");
  const expected = Buffer.from(env.SCHEDULED_POST_DISPATCH_SECRET);
  const actual = Buffer.from(token || "");
  if (
    scheme?.toLowerCase() !== "bearer" ||
    !token ||
    actual.length !== expected.length ||
    !timingSafeEqual(actual, expected)
  ) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const { breached, alerted, windowDays, end, total, plans } = await checkXCostStopRule();
    return NextResponse.json(
      { breached, alerted, windowDays, end, total, plans },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch {
    log.warn({ errorCode: "x_cost_check_failed" }, "X cost stop-rule check failed");
    return NextResponse.json({ error: "X cost check failed" }, { status: 503 });
  }
}
