import { usesInstagramFacebookLogin } from "@/lib/accounts/instagram-facebook";
import { searchInstagramTags, type InstagramSearchKind } from "@/lib/accounts/instagram-search";
import { requireInstagramAdvanced } from "@/lib/features";
import { prisma } from "@/lib/prisma";
import { decryptConnectedAccountSecrets } from "@/lib/security/connected-account-secrets";
import { BadRequestError, ForbiddenError, NotFoundError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";

/** Finds partners, places or products to tag. Shared by the web route and the MCP App. */
export async function searchAccountInstagramTags(
  userId: string,
  accountId: string,
  kind: InstagramSearchKind | "catalog",
  query: string,
  catalogId?: string,
) {
  await requireInstagramAdvanced(userId);
  const account = await prisma.connectedAccount.findFirst({ where: { id: accountId, platform: "instagram" } });
  if (!account) throw new NotFoundError("Account not found");
  const workspace = await workspaceConnections(userId, account.workspaceId);
  if (!workspace.canEdit || account.userId !== workspace.userId) throw new ForbiddenError();
  if ((kind === "product" || kind === "catalog") && userId !== account.userId)
    await requireInstagramAdvanced(account.userId);
  const { accessToken, tokenMetadata } = decryptConnectedAccountSecrets(account);
  if (!usesInstagramFacebookLogin(tokenMetadata)) throw new BadRequestError();
  try {
    return { results: await searchInstagramTags(account.platformAccountId, accessToken, kind, query, catalogId) };
  } catch {
    return { results: null, canConnect: workspace.canConnect, workspaceId: account.workspaceId };
  }
}
