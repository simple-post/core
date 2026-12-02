import { z } from "zod";

import { getMentionLookupCapabilities } from "@/lib/accounts/mention-lookup-capabilities";
import { getReconnectImpact } from "@/lib/accounts/reconnect-impact";
import { getBillingStatus } from "@/lib/billing/subscriptions";
import { normalizePlatformId } from "@/lib/config";
import { credentialStatusDisplay } from "@/lib/i18n/validation-display";
import { getAccountConnectionLinks, getConnectAccountsUrl } from "@/lib/mcp/connect-guidance";
import { getConnectedAccountCredentialStatus } from "@/lib/oauth/credential-health";
import { prisma } from "@/lib/prisma";
import { decryptConnectedAccountSecrets } from "@/lib/security/connected-account-secrets";

export const listAccountsSchema = z.object({});

export const mcpAccountIdentitySchema = z.object({
  accountId: z.string().describe("SimplePost connected account ID to pass to posting tools."),
  platform: z.string().describe("Social platform key, such as x, instagram, facebook, or linkedin."),
  username: z.string().nullable().describe("Platform username or handle when available."),
  displayName: z.string().nullable().describe("Human-readable account or page name when available."),
  profilePicture: z
    .string()
    .nullable()
    .optional()
    .describe("Public URL for the account's profile picture, when available."),
});

export const mcpAccountSchema = mcpAccountIdentitySchema.extend({
  canLookupXUsers: z.boolean().optional(),
  canSearchMentionFollowers: z.boolean().optional(),
  canSearchFacebookPages: z.boolean().optional(),
  canLookupInstagramHandles: z.boolean().optional(),
  trialAllowance: z
    .object({
      limit: z.number(),
      used: z.number(),
      remaining: z.number(),
      expiresAt: z.string(),
    })
    .optional()
    .describe(
      "Trial posts remaining for this platform, shared across its accounts. Scheduling consumes allowance; drafts do not. Zero remaining means the current allowance does not permit another scheduled or immediate post.",
    ),
  credentialStatus: z
    .object({
      state: z.string(),
      severity: z.enum(["ok", "warning", "error"]),
      label: z.string(),
      message: z.string(),
      action: z.enum(["none", "refresh", "reconnect"]),
      expiresAt: z.string().nullable(),
      refreshTokenExpiresAt: z.string().nullable(),
      affectedQueuedPosts: z.number().int().nonnegative().optional(),
    })
    .describe("Safe credential health summary. If action is reconnect, ask the user to reconnect before posting."),
});

export const listAccountsOutputSchema = z.object({
  kind: z.literal("accounts"),
  accounts: z.array(mcpAccountSchema),
  summary: z.object({
    total: z.number(),
    platforms: z.array(z.string()),
  }),
  connectionLinks: z
    .array(
      z.object({
        platform: z.string(),
        name: z.string(),
        connectionType: z.enum(["oauth", "manual"]),
        url: z.string(),
      }),
    )
    .describe(
      "User-bound links valid for one hour. Show the requested platform's URL unchanged. OAuth platforms open provider authorization after SimplePost sign-in; manual platforms open their setup form. Never request provider passwords, tokens or keys in chat. Refresh this tool if a link expires.",
    ),
  connectAccountsUrl: z
    .string()
    .optional()
    .describe(
      "Present only when no account is connected: the SimplePost page where the user connects one. Show it as a clickable link; no tool can connect accounts.",
    ),
});

export async function listAccounts(
  userId: string,
  workspaceId: string | null = null,
  canEdit = workspaceId === null,
): Promise<z.infer<typeof listAccountsOutputSchema>> {
  const [accounts, billing] = await Promise.all([
    prisma.connectedAccount.findMany({
      where: { userId, workspaceId },
      orderBy: { createdAt: "desc" },
    }),
    workspaceId ? null : getBillingStatus(userId),
  ]);

  const mappedAccounts = accounts.map((storedAccount) => {
    const account = decryptConnectedAccountSecrets(storedAccount);
    const credentialStatus = credentialStatusDisplay(getConnectedAccountCredentialStatus(account));
    const trialUsed = billing?.trial?.platformUsage[normalizePlatformId(account.platform)] ?? 0;
    return {
      accountId: account.id,
      ...getMentionLookupCapabilities(account, canEdit),
      ...(billing?.accessType === "trial" &&
        billing.trial && {
          trialAllowance: {
            limit: billing.trial.postsPerPlatform,
            used: trialUsed,
            remaining: Math.max(0, billing.trial.postsPerPlatform - trialUsed),
            expiresAt: billing.trial.expiresAt,
          },
        }),
      credentialStatus: {
        action: credentialStatus.action,
        expiresAt: credentialStatus.expiresAt,
        label: credentialStatus.label,
        message: credentialStatus.message,
        refreshTokenExpiresAt: credentialStatus.refreshTokenExpiresAt,
        severity: credentialStatus.severity,
        state: credentialStatus.state,
      },
      displayName: account.displayName,
      platform: account.platform,
      profilePicture: account.profilePicture,
      username: account.username,
    };
  });
  const impact = await getReconnectImpact(
    userId,
    mappedAccounts
      .filter((account) => account.credentialStatus.state === "reauth_required")
      .map((account) => account.accountId),
  );
  for (const account of mappedAccounts) {
    if (impact.has(account.accountId))
      Object.assign(account.credentialStatus, { affectedQueuedPosts: impact.get(account.accountId) });
  }

  return {
    kind: "accounts" as const,
    connectionLinks: workspaceId ? [] : getAccountConnectionLinks(userId),
    accounts: mappedAccounts,
    summary: {
      total: mappedAccounts.length,
      platforms: [...new Set(mappedAccounts.map((account) => account.platform))],
    },
    ...(!workspaceId && mappedAccounts.length === 0 && { connectAccountsUrl: getConnectAccountsUrl() }),
  };
}
