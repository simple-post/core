import { serverMessage } from "@/lib/i18n/server";
import { POST_CREDENTIAL_MIN_VALIDITY_MS, refreshConnectedAccountIfNeeded } from "@/lib/oauth/credential-health";
import { reloadAccountSecrets, withAccountLock } from "@/lib/posting/account-lock";
import { prisma } from "@/lib/prisma";
import { decryptConnectedAccountSecrets } from "@/lib/security/connected-account-secrets";
import { fetchTikTokCreatorInfo } from "@/lib/tiktok/creator-info";
import { NotFoundError, ForbiddenError, BadRequestError } from "@/lib/utils/errors";

export async function getAccountTikTokCreatorInfo(userId: string, accountId: string, workspaceId?: string | null) {
  return fetchTikTokCreatorInfo(await getTikTokAccountToken(userId, accountId, workspaceId));
}

export async function getTikTokAccountToken(userId: string, accountId: string, workspaceId?: string | null) {
  const storedAccount = await prisma.connectedAccount.findUnique({ where: { id: accountId } });
  if (!storedAccount || (workspaceId !== undefined && storedAccount.workspaceId !== workspaceId)) {
    throw new NotFoundError(serverMessage("Account not found"));
  }

  if (storedAccount.userId !== userId) {
    throw new ForbiddenError(serverMessage("You don't have permission to access this account"));
  }

  if (storedAccount.platform.toLowerCase() !== "tiktok") {
    throw new BadRequestError(serverMessage("This endpoint only supports TikTok accounts"));
  }

  const account = decryptConnectedAccountSecrets(storedAccount);
  // TikTok rotates refresh tokens; the lock keeps this refresh from racing
  // a concurrent publish for the same account.
  const refreshResult = await withAccountLock(account.id, async () => {
    let freshAccount;
    if (workspaceId === undefined) {
      freshAccount = await reloadAccountSecrets(account);
    } else {
      const current = await prisma.connectedAccount.findFirst({ where: { id: accountId, userId, workspaceId } });
      if (!current) throw new NotFoundError(serverMessage("Account not found"));
      freshAccount = decryptConnectedAccountSecrets(current);
    }
    return refreshConnectedAccountIfNeeded(freshAccount, {
      minValidityMs: POST_CREDENTIAL_MIN_VALIDITY_MS,
      reason: "post",
    });
  });
  if (refreshResult.error) {
    throw new BadRequestError(refreshResult.error);
  }
  return refreshResult.account.accessToken;
}
