import { getReconnectImpact } from "@/lib/accounts/reconnect-impact";
import type { Locale } from "@/lib/i18n/locales";
import { credentialStatusDisplay } from "@/lib/i18n/validation-display";
import { getConnectedAccountCredentialStatus } from "@/lib/oauth/credential-health";
import { prisma } from "@/lib/prisma";
import { decryptConnectedAccountSecrets } from "@/lib/security/connected-account-secrets";

import type { Prisma } from "@prisma/client";

export async function listConnectionSummaries(
  userId: string,
  workspaceId: string | null,
  locale?: Locale,
  excludeYouTube = false,
) {
  const stored = await prisma.connectedAccount.findMany({
    where: { userId, workspaceId, ...(excludeYouTube && { platform: { not: "youtube" } }) },
    orderBy: { createdAt: "desc" },
  });
  const connections = stored.map((row) => {
    const account = decryptConnectedAccountSecrets(row);
    return { account, credentialStatus: credentialStatusDisplay(getConnectedAccountCredentialStatus(account), locale) };
  });
  const reconnectImpact = await getReconnectImpact(
    userId,
    connections
      .filter(({ credentialStatus }) => credentialStatus.state === "reauth_required")
      .map(({ account }) => account.id),
  );
  for (const { account, credentialStatus } of connections) {
    if (reconnectImpact.has(account.id)) credentialStatus.affectedQueuedPosts = reconnectImpact.get(account.id);
  }
  return connections;
}

/** Accounts whose saved connection no longer works, so nothing can be read or posted until they are reconnected. */
export async function accountsNeedingReconnect(where: Prisma.ConnectedAccountWhereInput): Promise<Set<string>> {
  const rows = await prisma.connectedAccount.findMany({ where });
  return new Set(
    rows
      .filter(
        (row) => getConnectedAccountCredentialStatus(decryptConnectedAccountSecrets(row)).state === "reauth_required",
      )
      .map((row) => row.id),
  );
}
