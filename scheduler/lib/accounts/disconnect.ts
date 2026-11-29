import { serverMessage } from "@/lib/i18n/server";
import { prisma } from "@/lib/prisma";
import { NotFoundError } from "@/lib/utils/errors";

export async function disconnectAccount(userId: string, workspaceId: string | null, accountId: string) {
  const { count } = await prisma.connectedAccount.deleteMany({ where: { id: accountId, userId, workspaceId } });
  if (count === 0) throw new NotFoundError(serverMessage("Account not found"));
}
