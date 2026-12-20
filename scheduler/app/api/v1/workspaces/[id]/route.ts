import { type NextRequest, NextResponse } from "next/server";

import { handleApiError } from "@/lib/utils/errors";
import { readWorkspace } from "@/lib/workspaces/access";
import { applyWorkspaceCommand } from "@/lib/workspaces/commands";
import { commandSchema } from "@/lib/workspaces/contracts";
import { requireTeamWorkspaceSession } from "@/lib/workspaces/session";

type Context = { params: Promise<{ id: string }> };
export async function GET(req: NextRequest, { params }: Context) {
  try {
    const { user } = await requireTeamWorkspaceSession(req);
    const { id } = await params;
    return NextResponse.json(await readWorkspace(user, id, undefined, true));
  } catch (error) {
    return handleApiError(error, req);
  }
}
export async function POST(req: NextRequest, { params }: Context) {
  try {
    const { user } = await requireTeamWorkspaceSession(req);
    const { id } = await params;
    const cmd = commandSchema.parse(await req.json());
    return NextResponse.json(await applyWorkspaceCommand(user, id, cmd));
  } catch (error) {
    return handleApiError(error, req);
  }
}
