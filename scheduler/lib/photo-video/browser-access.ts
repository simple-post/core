import type { NextRequest } from "next/server";

import { pricingEnabled } from "@/lib/billing/plans";
import { assertActiveSubscription } from "@/lib/billing/subscriptions";
import { hasFeature } from "@/lib/features";
import { requireAuth, requireBrowserSession } from "@/lib/middleware/auth";
import { ForbiddenError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";

export async function videoPayer(request: NextRequest) {
  const id = pricingEnabled() ? request.nextUrl.searchParams.get("workspace") : null;
  const { user } = id ? await requireBrowserSession(request) : await requireAuth(request);
  if (!(await hasFeature(user.id, "VIDEO_EDITOR"))) throw new ForbiddenError();
  if (!id) return user.id;
  const membership = await workspaceConnections(user.id, id);
  if (!membership.canEdit) throw new ForbiddenError();
  await assertActiveSubscription(membership.userId);
  return membership.userId;
}
