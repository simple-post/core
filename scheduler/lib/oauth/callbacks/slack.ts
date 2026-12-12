import { NextResponse } from "next/server";

import { listSlackChannels } from "@simple-post/sdk";

import { OAuthCallbackError } from "@/lib/oauth/errors";
import type { CallbackContext } from "@/lib/oauth/types";
import { prisma } from "@/lib/prisma";
import {
  decryptConnectedAccountSecrets,
  encryptConnectedAccountSecrets,
} from "@/lib/security/connected-account-secrets";

export type PendingSlackInstallation = {
  accessToken: string;
  teamId: string;
  installerId: string;
  botUserId: string;
  identity?: string;
};

export async function handleSlackCallback(ctx: CallbackContext) {
  const { teamId, installerId, botUserId } = ctx.tokenData;
  if (
    !ctx.accessToken ||
    typeof teamId !== "string" ||
    typeof installerId !== "string" ||
    typeof botUserId !== "string" ||
    ctx.refreshToken ||
    ctx.expiresIn
  )
    throw new OAuthCallbackError("token_exchange_failed", "Invalid Slack installation.");
  const secret = encryptConnectedAccountSecrets({ accessToken: ctx.accessToken });
  const slack: PendingSlackInstallation = {
    teamId,
    installerId,
    botUserId,
    accessToken: secret.accessToken,
    ...(ctx.inboxIdentity && { identity: ctx.inboxIdentity }),
  };
  // Membership may be empty right after installation. Keep one encrypted
  // token for the picker and let the installer invite the bot, then refresh.
  await prisma.pendingOAuthConnection.deleteMany({
    where: { userId: ctx.userId, platform: "slack", expiresAt: { lt: new Date() } },
  });
  const pending = await prisma.pendingOAuthConnection.create({
    data: {
      userId: ctx.userId,
      platform: "slack",
      expiresAt: new Date(Date.now() + 15 * 60_000),
      data: {
        accounts: [],
        slack,
        ...(ctx.scope && { scope: ctx.scope }),
        ...(ctx.source && { source: ctx.source }),
        ...(ctx.workspaceId && { workspaceId: ctx.workspaceId }),
        ...(ctx.reconnectAccountId && { reconnectAccountId: ctx.reconnectAccountId }),
      },
    },
  });
  const picker = new URL("/accounts/connect/slack", ctx.baseURL);
  picker.searchParams.set("pendingId", pending.id);
  if (ctx.workspaceId) picker.searchParams.set("workspace", ctx.workspaceId);
  return NextResponse.redirect(picker);
}

export async function pendingSlackAccounts(slack?: PendingSlackInstallation) {
  if (!slack?.accessToken || !slack.installerId || !slack.botUserId || !slack.teamId)
    throw new OAuthCallbackError("profile_fetch_failed", "Incomplete Slack installation.");
  const { accessToken } = decryptConnectedAccountSecrets({
    accessToken: slack.accessToken,
    refreshToken: null,
    tokenMetadata: null,
  });
  const channels = await listSlackChannels({
    botToken: accessToken,
    teamId: slack.teamId,
    installerId: slack.installerId,
    botUserId: slack.botUserId,
  });
  return channels
    .filter((channel) => !slack.identity || channel.id === slack.identity)
    .map((channel) => ({
      id: channel.id,
      name: channel.displayName,
      accessToken,
      slackMetadata: channel.metadata,
    }));
}
