import { z } from "zod";

import { usesInstagramFacebookLogin } from "@/lib/accounts/instagram-facebook";
import {
  InstagramSearchPermissionError,
  instagramTaggingUnavailable,
  searchInstagramTags,
  type InstagramSearchKind,
} from "@/lib/accounts/instagram-search";
import { requireInstagramAdvanced } from "@/lib/features";
import { prisma } from "@/lib/prisma";
import { decryptConnectedAccountSecrets } from "@/lib/security/connected-account-secrets";
import { BadRequestError, ForbiddenError, NotFoundError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";

const inventoryGrant = z.object({
  inventory: z.object({
    pageId: z.string().regex(/^\d+$/u),
    businessId: z.string().regex(/^\d+$/u).optional(),
    encryptedToken: z.string().min(1),
  }),
});

/** Finds partners, places or products to tag. Shared by the web route and the MCP App. */
export async function searchAccountInstagramTags(
  userId: string,
  accountId: string,
  kind: InstagramSearchKind | "catalog" | "inventory",
  query: string,
  catalogId?: string,
) {
  await requireInstagramAdvanced(userId);
  const account = await prisma.connectedAccount.findFirst({ where: { id: accountId, platform: "instagram" } });
  if (!account) throw new NotFoundError("Account not found");
  const workspace = await workspaceConnections(userId, account.workspaceId);
  if (!workspace.canEdit || account.userId !== workspace.userId) throw new ForbiddenError();
  const shopping = kind === "product" || kind === "catalog" || kind === "inventory";
  if (shopping && userId !== account.userId) await requireInstagramAdvanced(account.userId);
  const { accessToken, tokenMetadata } = decryptConnectedAccountSecrets(account);
  if (!usesInstagramFacebookLogin(tokenMetadata)) throw new BadRequestError();
  const permission = {
    results: null,
    reason: "permission",
    canConnect: workspace.canConnect,
    workspaceId: account.workspaceId,
  } as const;
  if (kind === "inventory" && !workspace.canManage) throw new ForbiddenError();
  // A standard Facebook Login deliberately omits the optional shopping permission.
  // Offer the scoped reconnect before making a Graph request that cannot succeed.
  if (
    shopping &&
    !account.scope
      ?.split(/[,\s]+/u)
      .includes(kind === "inventory" ? "catalog_management" : "instagram_shopping_tag_products")
  )
    return permission;
  try {
    if (kind === "inventory") {
      const parsed = inventoryGrant.safeParse(tokenMetadata);
      if (!parsed.success) return permission;
      const { encryptedToken, pageId, businessId } = parsed.data.inventory;
      const { accessToken: userToken } = decryptConnectedAccountSecrets({
        accessToken: encryptedToken,
        refreshToken: null,
        tokenMetadata: null,
      });
      return {
        results: await searchInstagramTags(account.platformAccountId, userToken, kind, "", undefined, {
          pageId,
          businessId,
        }),
      };
    }
    const results = await searchInstagramTags(account.platformAccountId, accessToken, kind, query, catalogId);
    if (
      kind === "catalog" &&
      results.length === 0 &&
      (await instagramTaggingUnavailable(account.platformAccountId, accessToken))
    )
      return { results, taggingUnavailable: true } as const;
    return { results };
  } catch (error) {
    if (shopping && error instanceof InstagramSearchPermissionError) return permission;
    return { results: null, reason: "unavailable", canConnect: false } as const;
  }
}
