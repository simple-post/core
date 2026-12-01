import type { NextRequest } from "next/server";

import { hasFeature } from "@/lib/features";
import { requireAuth } from "@/lib/middleware/auth";
import { prisma } from "@/lib/prisma";
import { isApiKey } from "@/lib/security/api-keys";
import { NotFoundError } from "@/lib/utils/errors";

import { pilot } from "./protocol";

export async function partnerWorkspaceUser(req: NextRequest) {
  const bearer = req.headers.get("authorization");
  if (!bearer?.startsWith("Bearer ") || !isApiKey(bearer.slice(7))) throw new NotFoundError();
  const session = await requireAuth(req);
  if (session.session.token !== "api_key") throw new NotFoundError();
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: session.user.id },
    select: { id: true, name: true, email: true, emailVerified: true, personalWorkspaceName: true },
  });
  if (!pilot(user)) throw new NotFoundError();
  return user;
}
export async function postingWorkspaces(user: Awaited<ReturnType<typeof partnerWorkspaceUser>>) {
  const members = (await hasFeature(user.id, "TEAM_WORKSPACES"))
    ? await prisma.teamMember.findMany({
        where: { userId: user.id, role: { in: ["Admin", "Editor"] } },
        select: { workspace: { select: { id: true, name: true } } },
        orderBy: { workspace: { name: "asc" } },
      })
    : [];
  return { personal: { name: user.personalWorkspaceName }, workspaces: members.map((member) => member.workspace) };
}
