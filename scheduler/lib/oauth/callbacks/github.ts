import { NextResponse } from "next/server";

import { verifyGitHubConnection } from "@simple-post/sdk";

import { OAuthCallbackError } from "@/lib/oauth/errors";
import type { CallbackContext } from "@/lib/oauth/types";
import { upsertConnectedAccount } from "@/lib/oauth/upsert";

export async function handleGitHubCallback(ctx: CallbackContext) {
  if (!ctx.githubTarget) throw new OAuthCallbackError("invalid_state", "No GitHub destination was selected.");
  const account = await verifyGitHubConnection({ ...ctx.githubTarget, accessToken: ctx.accessToken }).catch(() => {
    throw new OAuthCallbackError("profile_fetch_failed", "Check the GitHub App installation, repository and category.");
  });
  await upsertConnectedAccount({
    platform: "github",
    userId: ctx.userId,
    workspaceId: ctx.workspaceId,
    reconnectAccountId: ctx.reconnectAccountId,
    platformAccountId: account.id,
    username: account.username,
    displayName: account.displayName,
    email: null,
    profilePicture: null,
    accessToken: ctx.accessToken,
    refreshToken: ctx.refreshToken,
    expiresAt: ctx.expiresIn ? new Date(Date.now() + ctx.expiresIn * 1000) : null,
    scope: null,
    tokenMetadata: {
      ...account.metadata,
      ...(ctx.tokenData.refresh_token_expires_in
        ? { refreshTokenExpiresAt: new Date(Date.now() + ctx.tokenData.refresh_token_expires_in * 1000).toISOString() }
        : {}),
    },
  });
  return NextResponse.redirect(`${ctx.baseURL}/accounts?success=true&platform=github`);
}
