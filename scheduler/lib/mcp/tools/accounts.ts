import { FIRST_COMMENT_REQUIRED_SCOPES } from "@simple-post/sdk/platform-names";
import { z } from "zod";

import { listConnectionSummaries } from "@/lib/accounts/connection-summaries";
import { getMentionLookupCapabilities } from "@/lib/accounts/mention-lookup-capabilities";
import { getBillingStatus } from "@/lib/billing/subscriptions";
import { normalizePlatformId } from "@/lib/config";
import { engagementPlatforms } from "@/lib/engagement";
import { getAccountConnectionLinks, getConnectAccountsUrl } from "@/lib/mcp/connect-guidance";

const needsFirstCommentScope = (platform: string) =>
  Object.hasOwn(FIRST_COMMENT_REQUIRED_SCOPES, normalizePlatformId(platform));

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
  // Granted platform permissions, listed only where first comments need an extra one.
  scope: z.string().nullable().optional(),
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
  youtube: z
    .object({ publishing: z.literal("web_app_only"), message: z.string() })
    .optional()
    .describe(
      "YouTube never appears in accounts here, even when a channel is connected. When the user asks for YouTube, give this reason. Do not call it unconnected.",
    ),
  connectAccountsUrl: z
    .string()
    .optional()
    .describe(
      "Present only when no account is connected: the SimplePost page where the user connects one. Show it as a clickable link; no tool can connect accounts.",
    ),
  whats_new_unseen: z
    .number()
    .int()
    .optional()
    .describe(
      "SimplePost features released since the agent last called whats_new. When above 0, call whats_new once after the user's request is done.",
    ),
});

/** With ENGAGEMENT_ADVANCED, accounts also say whether people can be tagged and looked up. */
export const advancedListAccountsOutputSchema = listAccountsOutputSchema.extend({
  accounts: z.array(
    mcpAccountSchema.extend({
      outboundMentionsEnabled: z.boolean().optional().describe("Tags and mentions of people are available."),
      canLookupXUsers: z.boolean().optional(),
      canSearchMentionFollowers: z.boolean().optional(),
      canSearchFacebookPages: z.boolean().optional(),
      canLookupInstagramHandles: z.boolean().optional(),
    }),
  ),
});

export async function listAccounts(
  userId: string,
  workspaceId: string | null = null,
  /** Also report who can be tagged from each account. Saved posts leave this out. */
  mentions?: { canEdit: boolean; actorId?: string },
): Promise<z.infer<typeof advancedListAccountsOutputSchema>> {
  const [connections, billing] = await Promise.all([
    listConnectionSummaries(userId, workspaceId, undefined, true),
    workspaceId ? null : getBillingStatus(userId),
  ]);

  const engaged = mentions ? await engagementPlatforms(userId, mentions.actorId) : [];
  const mappedAccounts = connections.map(({ account, credentialStatus }) => {
    const trialUsed = billing?.trial?.platformUsage[normalizePlatformId(account.platform)] ?? 0;
    return {
      accountId: account.id,
      ...(engaged.includes(account.platform) && {
        outboundMentionsEnabled: true,
        ...getMentionLookupCapabilities(account, mentions?.canEdit),
      }),
      ...(needsFirstCommentScope(account.platform) && { scope: account.scope }),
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
        ...(credentialStatus.affectedQueuedPosts !== undefined && {
          affectedQueuedPosts: credentialStatus.affectedQueuedPosts,
        }),
      },
      displayName: account.displayName,
      platform: account.platform,
      profilePicture: account.profilePicture,
      username: account.username,
    };
  });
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
