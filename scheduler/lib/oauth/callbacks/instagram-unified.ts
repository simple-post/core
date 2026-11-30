import { NextResponse } from "next/server";

import { authLogger } from "@/lib/logger";
import { CONNECTED_ACCOUNT_CREDENTIAL_TRANSACTION_OPTIONS } from "@/lib/oauth/connected-account-lock";
import { OAuthCallbackError } from "@/lib/oauth/errors";
import {
  INSTAGRAM_UNIFIED_GRAPH,
  instagramUnifiedConfig,
  instagramUnifiedLegacyIds,
  usesInstagramUnifiedLogin,
} from "@/lib/oauth/instagram-login";
import { readMetaError } from "@/lib/oauth/meta-error";
import { createOAuthState } from "@/lib/oauth/state";
import type { CallbackContext, OAuthTokenResponse } from "@/lib/oauth/types";
import { upsertConnectedAccount } from "@/lib/oauth/upsert";
import { prisma } from "@/lib/prisma";
import {
  decryptConnectedAccountSecrets,
  decryptTokenMetadata,
  encryptConnectedAccountSecrets,
} from "@/lib/security/connected-account-secrets";

import { fetchInstagramProfile, instagramProfileIds } from "./instagram";

const PUBLISH_SCOPES = ["instagram_basic", "instagram_content_publish"];
const SCOPE_MIGRATIONS = {
  instagram_business_manage_comments: "instagram_manage_comments",
  instagram_business_manage_insights: "instagram_manage_insights",
  instagram_business_manage_messages: "instagram_manage_messages",
} as const;

async function readGraph<T>(url: URL, accessToken?: string): Promise<T> {
  const response = await fetch(url, {
    headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined,
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  if (!response?.ok) {
    const provider = response && (await readMetaError(response));
    authLogger.warn(
      {
        path: url.pathname,
        status: response?.status,
        metaCode: provider?.code,
        metaSubcode: provider?.subcode,
        metaTraceId: provider?.traceId,
      },
      "Instagram Unified Login Graph request failed",
    );
    throw new OAuthCallbackError("token_exchange_failed", "Meta could not verify Instagram authorization.");
  }
  // Meta may encode IDs as JSON numbers wider than JavaScript's safe integer range.
  try {
    return JSON.parse(await response.text(), (key, value: unknown, context?: { source?: string }) =>
      ["id", "ig_id", "legacy_instagram_user_id", "client_business_id", "app_id"].includes(key) &&
      typeof value === "number"
        ? context?.source
        : value,
    ) as T;
  } catch {
    throw new OAuthCallbackError("token_exchange_failed", "Meta returned an invalid Instagram authorization response.");
  }
}

export async function exchangeInstagramUnifiedCode(code: string, redirectUri: string): Promise<OAuthTokenResponse> {
  const config = instagramUnifiedConfig();
  if (!config) throw new OAuthCallbackError("token_exchange_failed", "Instagram Unified Login is not configured.");
  const url = new URL(`${INSTAGRAM_UNIFIED_GRAPH}/oauth/access_token`);
  url.search = new URLSearchParams({
    client_id: config.clientId,
    client_secret: config.clientSecret,
    redirect_uri: redirectUri,
    code,
  }).toString();
  return readGraph<OAuthTokenResponse>(url);
}

type GrantedAccount = { id: string; username?: string; name?: string; profile_picture_url?: string };
type InstagramIdentity = GrantedAccount & { ig_id?: string; legacy_instagram_user_id?: string };
const validId = (value: unknown): value is string => typeof value === "string" && /^\d+$/u.test(value);
const identityIds = (profile: InstagramIdentity) =>
  [profile.id, profile.ig_id, profile.legacy_instagram_user_id].filter((id) => validId(id));

async function assignedAccounts(accessToken: string): Promise<GrantedAccount[]> {
  const url = new URL(`${INSTAGRAM_UNIFIED_GRAPH}/me/assigned_instagram_accounts`);
  url.searchParams.set("fields", "id,username");
  const accounts = new Map<string, GrantedAccount>();
  const cursors = new Set<string>();
  for (;;) {
    const { data, paging } = await readGraph<{
      data?: GrantedAccount[];
      paging?: { next?: string; cursors?: { after?: string } };
    }>(url, accessToken);
    if (!Array.isArray(data) || data.some((account) => !validId(account?.id)))
      throw new OAuthCallbackError("profile_fetch_failed", "Meta did not return valid Instagram accounts.");
    for (const account of data) accounts.set(account.id, account);
    if (!paging?.next) return [...accounts.values()];
    const cursor = paging.cursors?.after;
    if (!cursor || cursors.has(cursor))
      throw new OAuthCallbackError("profile_fetch_failed", "Meta returned an invalid Instagram account page.");
    cursors.add(cursor);
    url.searchParams.set("after", cursor);
  }
}

export type InstagramPendingGrant = {
  accessToken: string;
  expiresAt: string | null;
  tokenMetadata: {
    instagramLogin: "unified";
    instagramBusinessId: string;
    instagramConfigId: string;
  };
};

export type InstagramPendingAccount = {
  reconnectAccountId?: string;
  legacyAccountIds?: string[];
  previousIdentity?: { platformAccountId: string; updatedAt: string };
};

export async function handleInstagramUnifiedCallback(ctx: CallbackContext, requireInbox: boolean) {
  const config = instagramUnifiedConfig();
  if (!config) throw new OAuthCallbackError("token_exchange_failed", "Instagram Unified Login is not configured.");

  const debug = new URL(`${INSTAGRAM_UNIFIED_GRAPH}/debug_token`);
  debug.searchParams.set("input_token", ctx.accessToken);
  const [token, business, accounts] = await Promise.all([
    readGraph<{
      data?: {
        app_id?: string;
        is_valid?: boolean;
        scopes?: string[];
        expires_at?: number;
        data_access_expires_at?: number;
      };
    }>(debug, `${config.clientId}|${config.clientSecret}`),
    readGraph<{ client_business_id?: string }>(
      new URL(`${INSTAGRAM_UNIFIED_GRAPH}/me?fields=client_business_id`),
      ctx.accessToken,
    ),
    assignedAccounts(ctx.accessToken),
  ]);
  const grant = token.data;
  if (grant?.is_valid !== true || grant.app_id !== config.clientId || !validId(business.client_business_id))
    throw new OAuthCallbackError("token_exchange_failed", "Meta did not return a valid business portfolio grant.");
  const scopes = new Set(grant.scopes);
  if (PUBLISH_SCOPES.some((scope) => !scopes.has(scope)))
    throw new OAuthCallbackError("token_exchange_failed", "The Instagram publishing permissions were not granted.");
  if (requireInbox && !scopes.has("instagram_manage_comments"))
    return NextResponse.redirect(`${ctx.baseURL}/inbox?connection=permissions`);
  const expiresIn = typeof ctx.expiresIn === "number" && ctx.expiresIn > 0 ? ctx.expiresIn : undefined;
  const expiry = Math.min(
    ...[grant.expires_at, grant.data_access_expires_at].filter(
      (value): value is number => typeof value === "number" && Number.isFinite(value) && value > 0,
    ),
    expiresIn ? Date.now() / 1000 + expiresIn : Infinity,
  );
  const expiresAt = Number.isFinite(expiry) ? new Date(expiry * 1000) : null;
  if (expiresAt && expiresAt.getTime() <= Date.now())
    throw new OAuthCallbackError("token_exchange_failed", "Meta returned an expired Instagram grant.");

  const stored = await prisma.connectedAccount.findMany({
    where: { userId: ctx.userId, workspaceId: ctx.workspaceId ?? null, platform: "instagram" },
  });
  const reconnect = stored.find((account) => account.id === ctx.reconnectAccountId);
  if (ctx.reconnectAccountId && !reconnect)
    throw new OAuthCallbackError("reconnect_account_mismatch", "Choose the same account to reconnect.");
  const relevant =
    reconnect && accounts.some((account) => account.id === reconnect.platformAccountId)
      ? accounts.filter((account) => account.id === reconnect.platformAccountId)
      : accounts;
  const profiles = await Promise.all(
    relevant.map(async (account) => {
      const url = new URL(`${INSTAGRAM_UNIFIED_GRAPH}/${account.id}`);
      url.searchParams.set("fields", "id,username,name,profile_picture_url,ig_id,legacy_instagram_user_id");
      const profile = await readGraph<InstagramIdentity>(url, ctx.accessToken);
      if (profile.id !== account.id)
        throw new OAuthCallbackError("profile_fetch_failed", "Meta returned an unexpected Instagram account ID.");
      return { ...account, ...profile };
    }),
  );

  const legacyProfiles = new Map<string, Promise<Awaited<ReturnType<typeof fetchInstagramProfile>> | null>>();
  const matching = async (profile: InstagramIdentity, previous: (typeof stored)[number]) => {
    const ids = identityIds(profile);
    if (ids.includes(previous.platformAccountId)) return true;
    // A handle or signed reconnect ID only identifies a candidate. Verify
    // that the old Instagram Login grant also reports a matching Meta ID.
    try {
      let legacyProfile = legacyProfiles.get(previous.id);
      if (!legacyProfile) {
        const credentials = decryptConnectedAccountSecrets(previous);
        if (usesInstagramUnifiedLogin(credentials.tokenMetadata)) return false;
        legacyProfile = fetchInstagramProfile(credentials.accessToken).catch(() => null);
        legacyProfiles.set(previous.id, legacyProfile);
      }
      const identity = await legacyProfile;
      return identity !== null && instagramProfileIds(identity).some((id) => ids.includes(id));
    } catch {
      return false;
    }
  };

  const selections: Array<{ profile: InstagramIdentity; previous?: (typeof stored)[number] }> = [];
  for (const profile of profiles) {
    const ids = identityIds(profile);
    const candidates = stored.filter(
      (previous) =>
        previous.id === reconnect?.id ||
        ids.includes(previous.platformAccountId) ||
        (!!profile.username && profile.username.toLowerCase() === previous.username?.toLowerCase()),
    );
    const matches = await Promise.all(candidates.map((previous) => matching(profile, previous)));
    const verified = candidates.filter((_, index) => matches[index]);
    if (reconnect && !verified.some((previous) => previous.id === reconnect.id)) continue;
    if (verified.length > 1 || (candidates.length > 0 && verified.length === 0)) {
      if (profiles.length > 1 && !reconnect) continue;
      throw new OAuthCallbackError("reconnect_account_mismatch", "Choose the same account to reconnect.");
    }
    const previous = verified[0];
    const previousScopes = new Set(previous?.scope?.split(/[\s,]+/u));
    if (
      Object.entries(SCOPE_MIGRATIONS).some(
        ([oldScope, newScope]) =>
          (previousScopes.has(oldScope) || previousScopes.has(newScope)) && !scopes.has(newScope),
      )
    ) {
      if (profiles.length > 1 && !reconnect) continue;
      throw new OAuthCallbackError("token_exchange_failed", "The new grant omits an existing Instagram permission.");
    }
    selections.push({ profile, previous });
  }
  if (reconnect && selections.length !== 1) {
    const previous = legacyProfiles.get(reconnect.id);
    if (
      (previous && (await previous) === null) ||
      (profiles.length === 0 && !usesInstagramUnifiedLogin(decryptTokenMetadata(reconnect.tokenMetadata)))
    ) {
      // Legacy OAuth can issue a fresh proof of the stored ID when the old
      // token can no longer prove which account Unified Login returned.
      const recovery = new URL("/api/connect/instagram", ctx.baseURL);
      recovery.searchParams.set(
        "legacyRecovery",
        createOAuthState(ctx.userId, "instagram", ctx.source, requireInbox ? reconnect.id : undefined, undefined, {
          workspaceId: ctx.workspaceId,
          reconnectAccountId: reconnect.id,
          instagramLegacyRecovery: true,
        }),
      );
      return NextResponse.redirect(recovery);
    }
    throw new OAuthCallbackError("reconnect_account_mismatch", "Choose the same account to reconnect.");
  }
  if (selections.length === 0)
    throw new OAuthCallbackError("profile_fetch_failed", "No Instagram professional account was shared.");

  const legacyIdsFor = (profile: InstagramIdentity, previous?: (typeof stored)[number]) => [
    ...new Set([
      ...identityIds(profile),
      ...(previous
        ? [previous.platformAccountId, ...instagramUnifiedLegacyIds(decryptTokenMetadata(previous.tokenMetadata))]
        : []),
    ]),
  ];
  const tokenMetadata = {
    instagramLogin: "unified" as const,
    instagramBusinessId: business.client_business_id,
    instagramConfigId: config.configId,
  };
  if (!reconnect && profiles.length > 1) {
    const now = Date.now();
    const expires = Math.min(now + 30 * 60_000, expiresAt?.getTime() ?? Infinity);
    const { accessToken: pendingToken } = encryptConnectedAccountSecrets({ accessToken: ctx.accessToken });
    const instagramGrant: InstagramPendingGrant = {
      accessToken: pendingToken,
      tokenMetadata,
      expiresAt: expiresAt?.toISOString() ?? null,
    };
    await prisma.pendingOAuthConnection.deleteMany({
      where: { userId: ctx.userId, platform: "instagram", expiresAt: { lt: new Date(now) } },
    });
    const pending = await prisma.pendingOAuthConnection.create({
      data: {
        userId: ctx.userId,
        platform: "instagram",
        expiresAt: new Date(expires),
        data: {
          instagramGrant,
          scope: [...scopes].join(","),
          ...(ctx.source && { source: ctx.source }),
          ...(ctx.workspaceId && { workspaceId: ctx.workspaceId }),
          accounts: selections.map(({ profile, previous }) => ({
            id: profile.id,
            name: profile.name ?? null,
            username: profile.username ?? null,
            profilePicture: profile.profile_picture_url ?? null,
            legacyAccountIds: legacyIdsFor(profile, previous),
            ...(previous && {
              reconnectAccountId: previous.id,
              ...(previous.platformAccountId !== profile.id && {
                previousIdentity: {
                  platformAccountId: previous.platformAccountId,
                  updatedAt: previous.updatedAt.toISOString(),
                },
              }),
            }),
          })),
        },
      },
    });
    return NextResponse.redirect(`${ctx.baseURL}/accounts/connect/instagram?pendingId=${pending.id}`);
  }

  await prisma.$transaction(async (tx) => {
    for (const { profile, previous } of selections) {
      await upsertConnectedAccount(
        {
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
          reconnectAccountId: previous?.id,
          ...(previous &&
            previous.platformAccountId !== profile.id && {
              previousIdentity: { platformAccountId: previous.platformAccountId, updatedAt: previous.updatedAt },
            }),
          platform: "instagram",
          platformAccountId: profile.id,
          accessToken: ctx.accessToken,
          refreshToken: null,
          expiresAt,
          scope: [...scopes].join(","),
          tokenMetadata: { ...tokenMetadata, instagramLegacyAccountIds: legacyIdsFor(profile, previous) },
          username: profile.username ?? null,
          displayName: profile.name || profile.username || profile.id,
          email: null,
          profilePicture: profile.profile_picture_url ?? null,
        },
        tx,
      );
    }
  }, CONNECTED_ACCOUNT_CREDENTIAL_TRANSACTION_OPTIONS);
  return NextResponse.redirect(`${ctx.baseURL}/accounts?success=true&platform=instagram`);
}
