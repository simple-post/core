import type { NextRequest } from "next/server";

import { assertActiveSubscription, type BillingGateContext } from "@/lib/billing/subscriptions";
import { requireAuth, requireBrowserSession } from "@/lib/middleware/auth";

export async function analyticsRequestSession(req: NextRequest, web: boolean, context: BillingGateContext) {
  const reading = req.method === "GET" || req.method === "HEAD";
  if (!web) return requireAuth(req, context, reading);

  const session = await requireBrowserSession(req);
  await assertActiveSubscription(session.user.id, context, { allowExpiredTrialRead: reading });
  return session;
}
