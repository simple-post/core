import { type NextRequest, NextResponse } from "next/server";

import { serverMessage } from "@/lib/i18n/server";
import { requireAuth, requireBrowserSession } from "@/lib/middleware/auth";
import { prisma } from "@/lib/prisma";
import { decryptConnectedAccountSecrets } from "@/lib/security/connected-account-secrets";
import { handleApiError, NotFoundError, ForbiddenError, BadRequestError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";

interface PinterestBoard {
  id: string;
  name: string;
  description?: string;
  pin_count?: number;
  privacy?: string;
}

interface PinterestBoardsResponse {
  items: PinterestBoard[];
  bookmark?: string;
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const workspaceId = request.nextUrl.searchParams.get("workspace");
    const session =
      workspaceId && !request.headers.has("authorization")
        ? await requireBrowserSession(request)
        : await requireAuth(request, { action: "list_social_account_boards", connectedAccountId: id });
    const scope = workspaceId ? await workspaceConnections(session.user.id, workspaceId) : undefined;

    // Fetch the account
    const storedAccount = await prisma.connectedAccount.findUnique({
      where: { id },
    });

    const account = storedAccount ? decryptConnectedAccountSecrets(storedAccount) : null;

    if (!account || (scope && account.workspaceId !== scope.workspaceId)) {
      throw new NotFoundError(serverMessage("Account not found"));
    }

    if (account.userId !== (scope?.userId ?? session.user.id)) {
      throw new ForbiddenError(serverMessage("You don't have permission to access this account"));
    }

    if (account.platform.toLowerCase() !== "pinterest") {
      throw new BadRequestError(serverMessage("This endpoint only supports Pinterest accounts"));
    }

    // Fetch boards from Pinterest API
    const response = await fetch("https://api.pinterest.com/v5/boards?page_size=100", {
      headers: {
        Authorization: `Bearer ${account.accessToken}`,
        "Content-Type": "application/json",
      },
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new BadRequestError(
        serverMessage("Failed to fetch Pinterest boards: {{value1}}", {
          value1: String((error as { message?: string }).message || response.statusText),
        }),
      );
    }

    const data = (await response.json()) as PinterestBoardsResponse;

    // Return simplified board list
    const boards = data.items.map((board) => ({
      id: board.id,
      name: board.name,
      description: board.description || null,
      pinCount: board.pin_count || 0,
    }));

    return NextResponse.json({ boards });
  } catch (error) {
    return handleApiError(error, request);
  }
}
