import { NextResponse } from "next/server";

import { resolveWordPressSite } from "@simple-post/sdk";

import { OAuthCallbackError } from "@/lib/oauth/errors";
import type { CallbackContext } from "@/lib/oauth/types";
import { upsertConnectedAccount } from "@/lib/oauth/upsert";
import { hasInboxScopes } from "@/lib/social/permissions";

export async function handleWordPressCallback(ctx: CallbackContext): Promise<NextResponse> {
  const identity = await resolveWordPressSite(ctx.accessToken, ctx.tokenData).catch(() => {
    throw new OAuthCallbackError("profile_fetch_failed", "Choose a WordPress.com site where you can publish posts.");
  });
  if (ctx.inboxIdentity && ctx.inboxIdentity !== identity.siteId)
    return NextResponse.redirect(`${ctx.baseURL}/inbox?connection=account`);
  // WordPress.com user IDs and site IDs are distinct. Store the actor only for
  // identifying our own replies in the Inbox.
  let wordPressUserId: string | undefined;
  if (hasInboxScopes(ctx.scope, ["comments", "users"])) {
    const response = await fetch("https://public-api.wordpress.com/rest/v1.1/me?fields=ID", {
      headers: { Authorization: `Bearer ${ctx.accessToken}` },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    const actor = response.ok ? await response.json() : null;
    if (!Number.isSafeInteger(actor?.ID) || actor.ID <= 0)
      throw new OAuthCallbackError("profile_fetch_failed", "Could not verify the WordPress.com user.");
    wordPressUserId = String(actor.ID);
  }
  await upsertConnectedAccount({
    userId: ctx.userId,
    workspaceId: ctx.workspaceId,
    reconnectAccountId: ctx.reconnectAccountId,
    platform: "wordpress",
    platformAccountId: identity.siteId,
    username: identity.username,
    displayName: identity.displayName,
    email: null,
    profilePicture: null,
    accessToken: ctx.accessToken,
    refreshToken: null,
    scope: ctx.scope ?? null,
    expiresAt: ctx.expiresIn ? new Date(Date.now() + ctx.expiresIn * 1000) : null,
    tokenMetadata: wordPressUserId ? { wordPressUserId } : undefined,
  });
  return NextResponse.redirect(`${ctx.baseURL}/accounts?success=true&platform=wordpress`);
}
