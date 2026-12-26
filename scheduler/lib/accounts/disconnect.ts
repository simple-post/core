import { rememberThreadsHistory } from "@/lib/accounts/threads-history";
import { lockUserForQuota } from "@/lib/billing/subscriptions";
import { serverMessage } from "@/lib/i18n/server";
import { prisma } from "@/lib/prisma";
import { ForbiddenError, NotFoundError } from "@/lib/utils/errors";
import { revokeYouTubeTokens } from "@/lib/youtube/revocation";

export async function disconnectAccount(userId: string, workspaceId: string | null, accountId: string) {
  const where = { id: accountId, userId, workspaceId };
  const { count } = await prisma.$transaction(async (tx) => {
    // Match OAuth's lock order so delete and reconnect cannot interleave.
    await lockUserForQuota(tx, userId);
    const connection = await tx.connectedAccount.findFirst({
      where,
      select: { id: true, userId: true, workspaceId: true, platform: true, platformAccountId: true },
    });
    if (connection) await rememberThreadsHistory(tx, connection);
    return tx.connectedAccount.deleteMany({ where });
  });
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
