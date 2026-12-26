import type { NextRequest } from "next/server";

import { accountAvatarResponse, avatarAccountSelect } from "@/lib/accounts/avatar-image";
import { serverMessage } from "@/lib/i18n/server";
import { requireReadAuth } from "@/lib/middleware/auth";
import { prisma } from "@/lib/prisma";
import { ForbiddenError, handleApiError, NotFoundError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const session = await requireReadAuth(request, { action: "load_social_account_avatar", connectedAccountId: id });

    const account = await prisma.connectedAccount.findUnique({
      where: { id },
      select: { ...avatarAccountSelect, userId: true, workspaceId: true },
    });

    if (!account) {
      throw new NotFoundError(serverMessage("Account not found"));
    }

    const workspace = account.workspaceId ? await workspaceConnections(session.user.id, account.workspaceId) : null;
    const ownerId = workspace?.userId ?? session.user.id;
    if (account.userId !== ownerId) {
      throw new ForbiddenError(serverMessage("You don't have permission to access this account"));
    }

    return await accountAvatarResponse(account);
  } catch (error) {
    return handleApiError(error, request);
  }
}
