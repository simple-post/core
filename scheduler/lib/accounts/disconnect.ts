import { serverMessage } from "@/lib/i18n/server";
import { prisma } from "@/lib/prisma";
import { ForbiddenError, NotFoundError } from "@/lib/utils/errors";
import { revokeYouTubeTokens } from "@/lib/youtube/revocation";

export async function disconnectAccount(userId: string, workspaceId: string | null, accountId: string) {
  const { count } = await prisma.connectedAccount.deleteMany({ where: { id: accountId, userId, workspaceId } });
  if (count !== 0) {
    // Does nothing for other platforms. The disconnect itself is already final,
    // and the scheduled dispatcher retries anything left in the queue.
    await revokeYouTubeTokens({ accountId }).catch(() => {});
    return;
  }
  // Preserve the existing API's errors while making the delete itself atomic.
  const account = await prisma.connectedAccount.findUnique({
    where: { id: accountId },
    select: { userId: true, workspaceId: true },
  });
  if (account && account.workspaceId === workspaceId && account.userId !== userId) {
    throw new ForbiddenError(serverMessage("You don't have permission to delete this account"));
  }
  throw new NotFoundError(serverMessage("Account not found"));
}
