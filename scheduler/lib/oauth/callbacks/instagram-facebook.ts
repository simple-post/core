import { NextResponse } from "next/server";

import { INSTAGRAM_FACEBOOK_SCOPES, usesInstagramFacebookLogin } from "@/lib/accounts/instagram-facebook";
import { allowsNewInstagramFacebookConnections } from "@/lib/accounts/instagram-facebook-config";
import { hasEngagement } from "@/lib/engagement";
import { getPlatformOAuthConfig } from "@/lib/oauth/config";
import { OAuthCallbackError } from "@/lib/oauth/errors";
import type { CallbackContext } from "@/lib/oauth/types";
import { prisma } from "@/lib/prisma";
import {
  decryptConnectedAccountSecrets,
  decryptTokenMetadata,
  encryptConnectedAccountSecrets,
} from "@/lib/security/connected-account-secrets";

import { fetchDirectInstagramProfileIds } from "./instagram";

const FACEBOOK_GRAPH = "https://graph.facebook.com/v25.0";
const PAGE_TASKS = new Set([
  "MANAGE",
  "CREATE_CONTENT",
  "PROFILE_PLUS_MANAGE",
  "PROFILE_PLUS_CREATE_CONTENT",
  "PROFILE_PLUS_FULL_CONTROL",
]);

type FacebookPage = {
  id?: string;
  business?: { id?: string };
  name?: string;
  access_token?: string;
  tasks?: string[];
  instagram_business_account?: { id: string; username?: string; name?: string; profile_picture_url?: string };
};

async function readGraph<T>(url: URL, accessToken?: string): Promise<T> {
  const response = await fetch(url, {
    headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined,
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok)
    throw new OAuthCallbackError("profile_fetch_failed", "Unable to verify Facebook's Instagram authorization.");
  return response.json();
}

export async function handleInstagramFacebookCallback(
  ctx: Pick<
    CallbackContext,
    "initiatorId" | "accessToken" | "baseURL" | "userId" | "source" | "workspaceId" | "reconnectAccountId"
  > & { instagramInventory?: true },
) {
  const accountsUrl = new URL("/accounts", ctx.baseURL);
  if (ctx.workspaceId) accountsUrl.searchParams.set("workspace", ctx.workspaceId);
  if (ctx.source) accountsUrl.searchParams.set("source", ctx.source);
  const reconnect = ctx.reconnectAccountId
    ? await prisma.connectedAccount.findFirst({
        where: {
          id: ctx.reconnectAccountId,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId ?? null,
          platform: "instagram",
        },
        select: { platformAccountId: true, accessToken: true, tokenMetadata: true, updatedAt: true },
      })
    : null;
  if (ctx.reconnectAccountId && !reconnect)
    throw new OAuthCallbackError("reconnect_account_mismatch", "Choose the same account to reconnect.");

  const alreadyUsesFacebook = usesInstagramFacebookLogin(decryptTokenMetadata(reconnect?.tokenMetadata ?? null));
  if (!allowsNewInstagramFacebookConnections() && !alreadyUsesFacebook)
    throw new OAuthCallbackError("invalid_state", "New Instagram connections through Facebook Login are disabled.");

  const switchingLogin = reconnect && !alreadyUsesFacebook;

  const facebook = getPlatformOAuthConfig("facebook")!;
  const exchangeUrl = new URL(`${FACEBOOK_GRAPH}/oauth/access_token`);
  exchangeUrl.search = new URLSearchParams({
    grant_type: "fb_exchange_token",
    client_id: facebook.clientId,
    client_secret: facebook.clientSecret,
    fb_exchange_token: ctx.accessToken,
  }).toString();
  const { access_token: userToken } = await readGraph<{ access_token?: string }>(exchangeUrl);
  if (!userToken) throw new OAuthCallbackError("no_access_token", "Facebook did not return a long-lived access token.");

  const permissions = await readGraph<{ data?: { permission: string; status: string }[] }>(
    new URL(`${FACEBOOK_GRAPH}/me/permissions`),
    userToken,
  );
  const granted = new Set(
    (permissions.data ?? []).filter(({ status }) => status === "granted").map(({ permission }) => permission),
  );
  if (!INSTAGRAM_FACEBOOK_SCOPES.every((scope) => granted.has(scope))) {
    accountsUrl.searchParams.set("instagramFacebook", "permissions");
    return NextResponse.redirect(accountsUrl);
  }

  // A prior grant can still appear in /me/permissions. Keep a business credential
  // only on an explicit, signed inventory reconnect initiated by the owner.
  const inventory =
    ctx.instagramInventory &&
    alreadyUsesFacebook &&
    (!ctx.initiatorId || ctx.userId === ctx.initiatorId) &&
    granted.has("catalog_management");
  const accounts = new Map<
    string,
    {
      id: string;
      username?: string;
      name?: string;
      pageName?: string;
      profilePicture?: string;
      accessToken: string;
      inventory?: { pageId: string; businessId?: string; encryptedToken: string };
    }
  >();
  const endpoint = new URL(`${FACEBOOK_GRAPH}/me/accounts`);
  endpoint.searchParams.set(
    "fields",
    (inventory ? "id,business{id}," : "") +
      "access_token,tasks,name,instagram_business_account{id,username,name,profile_picture_url}",
  );
  endpoint.searchParams.set("limit", "100");

  for (let pageNumber = 0; pageNumber < 20; pageNumber++) {
    const page = await readGraph<{
      data?: FacebookPage[];
      paging?: { next?: string; cursors?: { after?: string } };
    }>(endpoint, userToken);
    for (const pageAccount of page.data ?? []) {
      const ig = pageAccount.instagram_business_account;
      if (!ig?.id || !pageAccount.access_token || !pageAccount.tasks?.some((task) => PAGE_TASKS.has(task))) continue;
      if (reconnect && !switchingLogin && reconnect.platformAccountId !== ig.id) continue;
      accounts.set(ig.id, {
        id: ig.id,
        username: ig.username,
        pageName: pageAccount.name,
        name: ig.name,
        profilePicture: ig.profile_picture_url,
        accessToken: encryptConnectedAccountSecrets({ accessToken: pageAccount.access_token }).accessToken,
        ...(inventory &&
          pageAccount.id &&
          /^\d+$/u.test(pageAccount.id) && {
            inventory: {
              pageId: pageAccount.id,
              ...(pageAccount.business?.id && { businessId: pageAccount.business.id }),
              encryptedToken: encryptConnectedAccountSecrets({ accessToken: userToken }).accessToken,
            },
          }),
      });
    }
    if (!page.paging?.next || (reconnect && accounts.has(reconnect.platformAccountId))) break;
    const after = page.paging.cursors?.after;
    if (!after || after === endpoint.searchParams.get("after")) break;
    endpoint.searchParams.set("after", after);
  }

  let eligibleAccounts = [...accounts.values()];
  if (reconnect) {
    const exactMatch = accounts.get(reconnect.platformAccountId);
    if (exactMatch) {
      eligibleAccounts = [exactMatch];
    } else {
      // Direct login can return both Graph identifiers for the same profile.
      // An authenticated lookup can prove a match even when the stored ID differs.
      const ids =
        switchingLogin && reconnect.accessToken && accounts.size > 0
          ? await fetchDirectInstagramProfileIds(
              decryptConnectedAccountSecrets({ ...reconnect, refreshToken: null }).accessToken,
            ).catch(() => [])
          : [];
      eligibleAccounts = eligibleAccounts.filter((account) => ids.includes(account.id));
      if (eligibleAccounts.length !== 1)
        throw new OAuthCallbackError("reconnect_account_mismatch", "Choose the same account to reconnect.");
    }
  } else if (accounts.size === 0) {
    accountsUrl.searchParams.set("instagramFacebook", "noLinkedAccount");
    return NextResponse.redirect(accountsUrl);
  }

  const engagement = await hasEngagement("instagram", ctx.userId, ctx.initiatorId);
  const pending = await prisma.pendingOAuthConnection.create({
    data: {
      userId: ctx.initiatorId ?? ctx.userId,
      platform: "instagram",
      data: {
        accounts: eligibleAccounts,
        scope: [
          ...INSTAGRAM_FACEBOOK_SCOPES,
          ...[
            "instagram_manage_insights",
            "instagram_manage_comments",
            "instagram_manage_messages",
            "pages_manage_metadata",
          ].filter((permission) => engagement && granted.has(permission)),
          // Shopping has its own INSTAGRAM_ADVANCED grant, checked when the permission is requested.
          ...["instagram_shopping_tag_products"].filter((permission) => granted.has(permission)),
          ...(inventory && eligibleAccounts[0]?.inventory ? ["catalog_management"] : []),
        ].join(","),
        instagramViaFacebook: true,
        ...(ctx.source && { source: ctx.source }),
        ...(ctx.workspaceId && { workspaceId: ctx.workspaceId }),
        ...(ctx.reconnectAccountId && { reconnectAccountId: ctx.reconnectAccountId }),
        ...(switchingLogin && {
          instagramLoginSwitch: {
            platformAccountId: reconnect.platformAccountId,
            updatedAt: reconnect.updatedAt.toISOString(),
          },
        }),
      },
      expiresAt: new Date(Date.now() + 30 * 60 * 1000),
    },
  });
  accountsUrl.pathname = "/accounts/connect/instagram";
  accountsUrl.searchParams.set("pendingId", pending.id);
  return NextResponse.redirect(accountsUrl);
}
