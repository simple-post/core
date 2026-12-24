import type { NextRequest } from "next/server";

import { getCategoryWorkspaceId } from "@/lib/categories/service";
import { requireAuth, requireBrowserSession, requireReadAuth } from "@/lib/middleware/auth";
import { requireBigBangScheduling } from "@/lib/scheduling/access";

// Browser workspace planning uses membership and Admin checks in the scheduling
// services. Personal requests and bearer tokens keep normal billing and scope checks.
export async function requireSchedulingSession(req: NextRequest, workspaceId: string | null) {
  if (workspaceId && !req.headers.has("authorization")) return requireBrowserSession(req);
  return req.method === "GET" ? requireReadAuth(req) : requireAuth(req);
}

// Category mutations are addressed by ID. Never trust a workspace query parameter here.
export async function requireCategorySession(req: NextRequest, categoryId: string) {
  const bearer = req.headers.has("authorization");
  const session = bearer ? await requireAuth(req) : await requireBrowserSession(req);
  await requireBigBangScheduling(session.user.id);
  if (!bearer && !(await getCategoryWorkspaceId(session.user.id, categoryId))) return requireAuth(req);
  return session;
}
