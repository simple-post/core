import { createHash, randomBytes } from "node:crypto";

import { type NextRequest, NextResponse } from "next/server";

import { z } from "zod";

import { createConnectionHandoff, handoffSource } from "@/lib/accounts/assistant-handoff";
import { recordFunnelEvent } from "@/lib/analytics/events";
import { isSocialPlatformEnabled } from "@/lib/config";
import { env } from "@/lib/env";
import { requireAuth } from "@/lib/middleware/auth";
import { CONNECTED_ACCOUNT_CREDENTIAL_TRANSACTION_OPTIONS } from "@/lib/oauth/connected-account-lock";
import { OAUTH_ERROR_MESSAGES } from "@/lib/oauth/error-messages";
import { upsertConnectedAccount } from "@/lib/oauth/upsert";
import { prisma } from "@/lib/prisma";
import { decryptTokenMetadata, encryptTokenMetadata } from "@/lib/security/connected-account-secrets";
import { BadRequestError, ForbiddenError, GoneError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";

import {
  DISCORD_MANAGED,
  discordDestinations,
  discordMode,
  discordPermissions,
  exchangeDiscordCode,
  snowflake,
} from "./managed";

import type { PendingOAuthConnection } from "@prisma/client";

const lifetime = 10 * 60_000;
const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
const context = z.object({
  session: z.string(),
  botId: snowflake,
  workspaceId: z.string().optional(),
  source: z.literal("assistant_handoff").optional(),
  reconnectAccountId: z.string().optional(),
  channelId: snowflake.optional(),
});
const choice = context.extend({
  guildId: snowflake,
  installerId: snowflake,
  guildName: z.string(),
  accounts: z.array(z.object({ id: snowflake, name: z.string(), username: z.string() })),
});
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const stateKey = (state: string) => "discord-" + hash(state);
const callback = () => new URL("/api/connect/callback/discord", env.NEXT_PUBLIC_APP_URL).href;
type Session = Awaited<ReturnType<typeof requireAuth>>;

function browser(req: NextRequest, session: Session) {
  if (req.headers.has("authorization") || !session.session?.id)
    throw new ForbiddenError("A browser session is required.");
  return hash(session.session.id);
}

function check(request: NextRequest, session: Session, data: z.infer<typeof context>) {
  if (
    discordMode() !== "managed" ||
    data.botId !== process.env.DISCORD_CLIENT_ID ||
    data.session !== browser(request, session)
  )
    throw new ForbiddenError("Discord connection session changed.");
}

export async function beginDiscord(req: NextRequest) {
  const session = await requireAuth(req, { action: "connect_social_account", platform: "discord" });
  const userId = session.user.id;
  const query = req.nextUrl.searchParams;
  if (!isSocialPlatformEnabled("discord")) throw new BadRequestError("Discord is disabled.");
  const mode = discordMode();
  if (query.get("intent") === "mode") return NextResponse.json({ mode }, { headers });
  if (mode !== "managed") throw new BadRequestError("Discord application installation is unavailable.");
  if (query.get("intent") === "link") {
    const url = new URL("/accounts", env.NEXT_PUBLIC_APP_URL);
    url.searchParams.set("onboarding", "connect");
    url.searchParams.set("platform", "discord");
    url.searchParams.set("handoffToken", createConnectionHandoff(userId, "discord"));
    return NextResponse.json({ url: url.href }, { headers });
  }
  const sessionId = browser(req, session);
  const source = handoffSource(query.get("handoffToken"), userId, "discord");
  const { workspaceId } = await workspaceConnections(userId, query.get("workspace"), true);
  const reconnectAccountId = query.get("reconnectAccountId");
  // Assistant handoffs are personal. Never promote one into a workspace grant.
  if (source && (workspaceId || reconnectAccountId)) throw new ForbiddenError("Invalid Discord handoff.");
  const reconnect = reconnectAccountId
    ? await prisma.connectedAccount.findFirst({
        where: { id: reconnectAccountId, userId, workspaceId, platform: "discord" },
        select: { platformAccountId: true },
      })
    : null;
  if (reconnectAccountId && !reconnect) throw new ForbiddenError("Invalid Discord destination.");
  const botId = process.env.DISCORD_CLIENT_ID!;
  const state = randomBytes(32).toString("base64url");
  await prisma.pendingOAuthConnection.deleteMany({
    where: { userId, platform: "discord", expiresAt: { lte: new Date() } },
  });
  // Only a digest of a random, single-use state is stored. Bind it to this
  // logged-in browser and workspace, independent of redirect parameters.
  await prisma.pendingOAuthConnection.create({
    data: {
      id: stateKey(state),
      userId,
      platform: "discord",
      data: {
        session: sessionId,
        botId,
        ...(source && { source }),
        ...(workspaceId && { workspaceId }),
        ...(reconnect && reconnectAccountId && { reconnectAccountId, channelId: reconnect.platformAccountId }),
      },
      expiresAt: new Date(Date.now() + lifetime),
    },
  });
  await recordFunnelEvent(userId, "social_connection_started", { properties: { platform: "discord", source } });
  const url = new URL("https://discord.com/oauth2/authorize");
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: botId,
    redirect_uri: callback(),
    scope: "bot identify",
    permissions: discordPermissions,
    integration_type: "0",
    prompt: "consent",
    state,
  }).toString();
  return NextResponse.redirect(url, { status: 302, headers });
}

export async function completeDiscord(req: NextRequest) {
  const redirect = new URL("/accounts", env.NEXT_PUBLIC_APP_URL);
  let error: keyof typeof OAUTH_ERROR_MESSAGES = "invalid_state";
  try {
    const session = await requireAuth(req, { action: "connect_social_account", platform: "discord" });
    const userId = session.user.id;
    const query = req.nextUrl.searchParams;
    const state = query.get("state");
    if (!isSocialPlatformEnabled("discord") || !state || !/^[\w-]{43}$/u.test(state)) throw new Error("Invalid state.");
    const where = { id: stateKey(state), userId, platform: "discord", expiresAt: { gt: new Date() } };
    const pending = await prisma.pendingOAuthConnection.findFirst({ where });
    if (!pending) throw new Error("Missing state.");
    const saved = context.parse(pending.data);
    check(req, session, saved);
    const claim = await prisma.pendingOAuthConnection.deleteMany({ where });
    if (claim.count !== 1) throw new Error("Consumed state.");
    await workspaceConnections(userId, saved.workspaceId ?? null, true);
    if (saved.workspaceId) redirect.searchParams.set("workspace", saved.workspaceId);
    error = "authorization_denied";
    const code = query.get("code");
    if (query.has("error") || !code || code.length > 1024) throw new Error("Authorization cancelled.");
    error = "token_exchange_failed";
    const grant = await exchangeDiscordCode(code, callback());
    error = "profile_fetch_failed";
    const result = await discordDestinations(grant);
    const accounts = result.accounts.filter((account) => !saved.channelId || saved.channelId === account.id);
    if (saved.channelId && accounts.length === 0) {
      error = "reconnect_account_mismatch";
      throw new Error("Discord channel access changed.");
    }
    const picker = await prisma.pendingOAuthConnection.create({
      data: {
        userId,
        platform: "discord",
        data: encryptTokenMetadata({ ...saved, ...grant, accounts, guildName: result.guildName })!,
        expiresAt: new Date(Date.now() + lifetime),
      },
      select: { id: true },
    });
    redirect.pathname = "/accounts/connect/discord";
    redirect.searchParams.set("pendingId", picker.id);
  } catch {
    // No provider text, authorization code, state, tokens or user-supplied URLs
    // are included in redirects, telemetry or exception logs.
    redirect.searchParams.set("error", OAUTH_ERROR_MESSAGES[error]);
  }
  return NextResponse.redirect(redirect, { status: 302, headers });
}

async function selectedGrant(req: NextRequest, session: Session, pending: PendingOAuthConnection) {
  const parsed = choice.safeParse(decryptTokenMetadata(pending.data));
  if (
    !parsed.success ||
    session.user.id !== pending.userId ||
    !pending.expiresAt ||
    pending.expiresAt.getTime() <= Date.now()
  )
    throw new GoneError("Discord installation expired.");
  check(req, session, parsed.data);
  await workspaceConnections(session.user.id, parsed.data.workspaceId ?? null, true);
  return parsed.data;
}

export async function showDiscordChannels(req: NextRequest, session: Session, pending: PendingOAuthConnection) {
  const data = await selectedGrant(req, session, pending);
  return NextResponse.json(
    {
      id: pending.id,
      platform: "discord",
      guildName: data.guildName,
      accounts: data.accounts,
      workspaceId: data.workspaceId,
    },
    { headers },
  );
}

export async function saveDiscordChannels(
  req: NextRequest,
  session: Session,
  pending: PendingOAuthConnection,
  ids: unknown,
) {
  const data = await selectedGrant(req, session, pending);
  const parsed = z.array(snowflake).min(1).max(500).safeParse(ids);
  if (
    !parsed.success ||
    new Set(parsed.data).size !== parsed.data.length ||
    parsed.data.some((id) => !data.accounts.some((entry) => entry.id === id))
  )
    throw new BadRequestError("Select Discord channels from this installation.");
  const selected = new Set(parsed.data);
  const { guildId, installerId, botId, workspaceId, reconnectAccountId, source } = data;
  const grant = { guildId, installerId, botId };
  const latest = await discordDestinations(grant).catch(() => {
    throw new ForbiddenError("Discord access changed.");
  });
  const accounts = latest.accounts.filter((entry) => selected.has(entry.id));
  if (accounts.length !== selected.size) throw new ForbiddenError("Discord channel permissions changed.");
  const userId = session.user.id;
  await prisma.$transaction(async (tx) => {
    const claim = await tx.pendingOAuthConnection.deleteMany({
      where: {
        id: pending.id,
        userId,
        platform: "discord",
        expiresAt: { gt: new Date() },
      },
    });
    if (claim.count !== 1) throw new GoneError("Discord installation expired.");
    // The existing quota lock, workspace checks and each account write are in
    // the same transaction. A quota failure rolls the entire selection back.
    for (const account of accounts) {
      await upsertConnectedAccount(
        {
          userId,
          workspaceId,
          reconnectAccountId,
          platform: "discord",
          platformAccountId: account.id,
          accessToken: DISCORD_MANAGED,
          refreshToken: null,
          expiresAt: null,
          scope: null,
          username: account.username,
          displayName: latest.guildName + " · " + account.name,
          email: null,
          profilePicture: null,
          tokenMetadata: { ...grant, channelId: account.id },
        },
        tx,
      );
    }
  }, CONNECTED_ACCOUNT_CREDENTIAL_TRANSACTION_OPTIONS);
  await recordFunnelEvent(userId, "social_connection_completed", {
    key: "pending:" + pending.id,
    properties: { platform: "discord", source },
  });
  return NextResponse.json({ success: true, count: accounts.length, workspaceId, source }, { headers });
}
