import { NextResponse } from "next/server";

import { verifyVimeoAccount } from "@simple-post/sdk";

import { OAuthCallbackError } from "@/lib/oauth/errors";
import type { CallbackContext } from "@/lib/oauth/types";
import { upsertConnectedAccount } from "@/lib/oauth/upsert";

export async function handleVimeoCallback(ctx: CallbackContext) {
  const account = await verifyVimeoAccount(ctx.accessToken).catch(() => {
    throw new OAuthCallbackError(
      "profile_fetch_failed",
      "Vimeo did not confirm the authenticated account and publishing permissions.",
    );
  });
  const granted = new Set(account.scope.split(" "));
  if (ctx.inboxIdentity && ctx.inboxIdentity !== account.id)
    return NextResponse.redirect(`${ctx.baseURL}/inbox?connection=account`);
  if ((ctx.inboxIdentity || ctx.scope?.split(" ").includes("interact")) && !granted.has("interact"))
    return NextResponse.redirect(`${ctx.baseURL}/inbox?connection=permissions`);

  await upsertConnectedAccount({
    userId: ctx.userId,
    ...(ctx.workspaceId && { workspaceId: ctx.workspaceId }),
    ...(ctx.reconnectAccountId && { reconnectAccountId: ctx.reconnectAccountId }),
    platform: "vimeo",
    platformAccountId: account.id,
    accessToken: ctx.accessToken,
    refreshToken: null,
    expiresAt: null,
    scope: account.scope,
    username: null,
    displayName: account.name,
    email: null,
    profilePicture: null,
  });
  return NextResponse.redirect(`${ctx.baseURL}/accounts?success=true&platform=vimeo`);
}
