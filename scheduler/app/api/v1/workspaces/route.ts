import { type NextRequest, NextResponse } from "next/server";

import { z } from "zod";

import { partnerWorkspaceUser, postingWorkspaces } from "@/lib/partner/workspace-access";
import { handleApiError } from "@/lib/utils/errors";
import { acceptInvite, createWorkspace, listWorkspaces } from "@/lib/workspaces/access";
import { updatePersonalWorkspace } from "@/lib/workspaces/commands";
import { personalWorkspaceFields } from "@/lib/workspaces/contracts";
import { requireTeamWorkspaceSession } from "@/lib/workspaces/session";
export async function GET(req: NextRequest) {
  try {
    if (req.nextUrl.searchParams.get("view") === "posting")
      return NextResponse.json(await postingWorkspaces(await partnerWorkspaceUser(req)), {
        headers: { "Cache-Control": "private, no-store" },
      });
    const { user } = await requireTeamWorkspaceSession(req);
    return NextResponse.json(await listWorkspaces(user));
  } catch (error) {
    return handleApiError(error, req);
  }
}
export async function POST(req: NextRequest) {
  try {
    const { user } = await requireTeamWorkspaceSession(req);
    const body = await req.json();
    if (body.action === "personalSettings") {
      return NextResponse.json(await updatePersonalWorkspace(user.id, personalWorkspaceFields.parse(body)));
    }
    if (body.action === "accept") {
      const input = z.object({ workspaceId: z.string(), inviteId: z.string() }).parse(body);
      return NextResponse.json(await acceptInvite(user, input.workspaceId, input.inviteId));
    }
    return NextResponse.json(await createWorkspace(user, body), { status: 201 });
  } catch (error) {
    return handleApiError(error, req);
  }
}
