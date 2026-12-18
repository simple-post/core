import { type NextRequest } from "next/server";

import { handleApiError } from "@/lib/utils/errors";
import { fileResponse } from "@/lib/workspaces/file-response";
import { readFile } from "@/lib/workspaces/files";
import { requireTeamWorkspaceSession } from "@/lib/workspaces/session";

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string; fileId: string }> }) {
  try {
    const { user } = await requireTeamWorkspaceSession(req);
    const { id, fileId } = await params;
    const file = await readFile(user, id, fileId);
    return fileResponse(req, file);
  } catch (error) {
    return handleApiError(error, req);
  }
}
