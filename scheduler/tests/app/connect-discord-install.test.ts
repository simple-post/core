import { NextRequest } from "next/server";

import { GET as callback } from "@/app/api/connect/callback/discord/route";
import { GET as start, POST as manual } from "@/app/api/connect/discord/route";
import { GET as show, POST as save } from "@/app/api/connect/pending/[id]/route";
import { createConnectionHandoff } from "@/lib/accounts/assistant-handoff";
import { DISCORD_MANAGED, discordDestinations, discordPermissions } from "@/lib/discord/managed";
import { getAccountConnectionLinks } from "@/lib/mcp/connect-guidance";
import { requireAuth } from "@/lib/middleware/auth";
import { refreshConnectedAccountIfNeeded } from "@/lib/oauth/credential-health";
import { upsertConnectedAccount } from "@/lib/oauth/upsert";
import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/utils/errors";
import { workspaceConnections } from "@/lib/workspaces/connections";
import type { ConnectedAccount } from "@/types";

import type { PendingOAuthConnection } from "@prisma/client";

jest.mock("@/lib/middleware/auth", () => ({ requireAuth: jest.fn() }));
jest.mock("@/lib/workspaces/connections", () => ({ workspaceConnections: jest.fn() }));
jest.mock("@/lib/analytics/events", () => ({ recordFunnelEvent: jest.fn(), measurementFailure: () => "failed" }));
jest.mock("@/lib/oauth", () => ({ upsertConnectedAccount: jest.fn() }));
jest.mock("@/lib/oauth/upsert", () => ({ upsertConnectedAccount: jest.fn() }));
jest.mock("@/lib/prisma", () => ({
  prisma: {
    pendingOAuthConnection: { create: jest.fn(), findFirst: jest.fn(), deleteMany: jest.fn(), delete: jest.fn() },
    connectedAccount: { findFirst: jest.fn() },
    $transaction: jest.fn(),
  },
}));
const app = "https://app.example.org";
const guildId = "111111111111111111";
const botId = "222222222222222222";
const installerId = "333333333333333333";
const roleId = "444444444444444444";
const first = "555555555555555555";
const second = "666666666666666666";
const hidden = "777777777777777777";
const actor = { user: { id: "local-user" }, session: { id: "browser-A", token: "test-session" } };
const botSecret = "test-operator-bot";
const grant = { installerId, botId, guildId };
const pending = new Map<string, PendingOAuthConnection>();
const params = { params: Promise.resolve({ id: "pick" }) };
const request = (path: string, data?: unknown) =>
  new NextRequest(
    app + path,
    data ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) } : undefined,
  );
const account = (id: string) => ({ id, username: "user-" + id.slice(0, 3), bot: id === botId });
const member = (id: string) => ({ user: account(id), roles: id === botId ? [] : [roleId] });
const channel = (id: string, type: number, overrides: unknown[] = []) => ({
  id,
  guild_id: guildId,
  name: "channel-" + id.slice(0, 3),
  type,
  permission_overwrites: overrides,
});
const deny = (id: string, type = 1) => ({ type, id, deny: "1024", allow: "0" });
const allow = (id: string, type = 1) => ({ type, id, deny: "0", allow: "1024" });
const select = (ids: string[]) => save(request("/api/connect/pending/pick", { selectedAccountIds: ids }), params);
let manage = true,
  returnedGuild = true,
  hideFirst = false,
  wrongBot = false;
let fetchMock: jest.SpiedFunction<typeof fetch>;
beforeEach(() => {
  pending.clear();
  manage = true;
  returnedGuild = true;
  hideFirst = false;
  wrongBot = false;
  process.env.DISCORD_CLIENT_ID = botId;
  process.env.DISCORD_CLIENT_SECRET = "fake-client-secret";
  process.env.DISCORD_APP_BOT_TOKEN = botSecret;
  process.env.NEXT_PUBLIC_APP_URL = app;
  jest.mocked(requireAuth).mockResolvedValue(actor as Awaited<ReturnType<typeof requireAuth>>);
  jest
    .mocked(workspaceConnections)
    .mockImplementation(async (userId, workspaceId) => ({ userId, workspaceId, canManage: true }));
  (prisma.pendingOAuthConnection.create as jest.Mock).mockImplementation(
    async ({ data }: { data: PendingOAuthConnection }) => {
      const row = { ...data, id: data.id ?? "pick" };
      pending.set(row.id, row);
      return row;
    },
  );
  (prisma.pendingOAuthConnection.findFirst as jest.Mock).mockImplementation(
    async ({ where }: { where: { id: string; userId: string } }) => {
      const row = pending.get(where.id);
      return row?.userId === where.userId ? row : null;
    },
  );
  (prisma.pendingOAuthConnection.deleteMany as jest.Mock).mockImplementation(
    async ({ where }: { where: { id?: string } }) => ({ count: where.id && pending.delete(where.id) ? 1 : 0 }),
  );
  (prisma.$transaction as jest.Mock).mockImplementation(async (fn: (tx: typeof prisma) => Promise<unknown>) => {
    const snapshot = new Map(pending);
    try {
      return await fn(prisma);
    } catch (error) {
      for (const [id, value] of snapshot) pending.set(id, value);
      throw error;
    }
  });
  fetchMock = jest.spyOn(global, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    if (url.origin !== "https://discord.com" || init?.redirect !== "error") throw new Error("Untrusted request");
    const path = url.pathname.slice("/api/v10".length);
    if (path === "/oauth2/token")
      return Response.json({
        token_type: "Bearer",
        scope: "identify bot",
        access_token: "user-token",
        guild: returnedGuild ? { id: guildId } : undefined,
      });
    const auth = new Headers(init?.headers).get("authorization");
    if (path === "/users/@me" && auth === "Bearer user-token") return Response.json(account(installerId));
    if (auth !== "Bot " + botSecret) return new Response(null, { status: 401 });
    if (path === "/users/@me") return Response.json(account(wrongBot ? hidden : botId));
    const server = "/guilds/" + guildId;
    if (path === server)
      return Response.json({
        id: guildId,
        owner_id: hidden,
        name: "Town",
        roles: [
          { id: guildId, permissions: discordPermissions },
          { id: roleId, permissions: manage ? "32" : "0" },
        ],
      });
    for (const id of [botId, installerId]) if (path === server + "/members/" + id) return Response.json(member(id));
    if (path === server + "/channels")
      return Response.json([
        channel(first, 0, hideFirst ? [deny(botId)] : []),
        channel(second, 5, [deny(guildId, 0), allow(roleId, 0), allow(botId)]),
        channel(hidden, 0, [deny(installerId)]),
        channel("888888888888888888", 0, [deny(botId)]),
        channel("999999999999999999", 15),
        { ...channel(hidden, 0), guild_id: hidden },
      ]);
    return new Response(null, { status: 404 });
  });
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

async function authorize(query = "?workspace=team") {
  const response = await start(request("/api/connect/discord" + query));
  const url = new URL(response.headers.get("location")!);
  expect(url.pathname).toBe("/oauth2/authorize");
  expect(url.searchParams.get("scope")).toBe("bot identify");
  expect(url.searchParams.get("permissions")).toBe("101440");
  expect(url.searchParams.get("redirect_uri")).toBe(app + "/api/connect/callback/discord");
  expect(url.href).not.toContain(botSecret);
  return request(
    "/api/connect/callback/discord?code=auth-code&guild_id=" +
      hidden +
      "&permissions=8&state=" +
      url.searchParams.get("state"),
  );
}

it("binds the exchanged guild to the signed-in installer and atomically saves authorized channels", async () => {
  const response = await callback(await authorize());
  const redirect = new URL(response.headers.get("location")!);
  expect(redirect.pathname).toBe("/accounts/connect/discord");
  expect(redirect.searchParams.get("workspace")).toBe("team");
  expect(redirect.searchParams.get("pendingId")).toBe("pick");
  const list = await show(request("/api/connect/pending/pick"), params);
  const data = await list.json();
  expect(data.accounts.map((entry: { id: string }) => entry.id)).toEqual([first, second]);
  expect(data.guildName).toBe("Town");
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
  await expect(select([hidden])).resolves.toMatchObject({ status: 400 });
  await expect(select([first, first])).resolves.toMatchObject({ status: 400 });
  const saved = await select([first, second]);
  expect(await saved.json()).toMatchObject({ success: true, count: 2, workspaceId: "team" });
  for (const id of [first, second])
    expect(upsertConnectedAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "team",
        platformAccountId: id,
        accessToken: DISCORD_MANAGED,
        tokenMetadata: { ...grant, channelId: id },
      }),
      prisma,
    );
  const visible = JSON.stringify([
    data,
    jest.mocked(upsertConnectedAccount).mock.calls,
    jest.mocked(prisma.pendingOAuthConnection.create).mock.calls,
  ]);
  for (const secret of [botSecret, "auth-code", "fake-client-secret", "user-token"])
    expect(visible).not.toContain(secret);
  await expect(select([first])).resolves.toMatchObject({ status: 404 });
  expect(prisma.$transaction).toHaveBeenCalledTimes(1);
});

it("rejects state replay, cross-browser callbacks, bearer starts and account switches", async () => {
  const req = await authorize();
  jest
    .mocked(requireAuth)
    .mockResolvedValueOnce({ ...actor, session: { id: "B" } } as Awaited<ReturnType<typeof requireAuth>>);
  await expect(callback(req).then((response) => response.headers.get("location"))).resolves.toContain("error=");
  expect(fetchMock).not.toHaveBeenCalled();
  await callback(req);
  await expect(callback(req).then((response) => response.headers.get("location"))).resolves.toContain("error=");
  expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/oauth2/token"))).toHaveLength(1);
  const external = request("/api/connect/discord");
  external.headers.set("authorization", "Bearer untrusted");
  await expect(start(external)).resolves.toMatchObject({ status: 403 });
  jest
    .mocked(requireAuth)
    .mockResolvedValueOnce({ ...actor, user: { id: "other" } } as Awaited<ReturnType<typeof requireAuth>>);
  await expect(select([first])).resolves.toMatchObject({ status: 404 });
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
});
it("never relies on the guild_id query hint or an unrelated bot identity", async () => {
  returnedGuild = false;
  await expect(callback(await authorize()).then((response) => response.headers.get("location"))).resolves.toContain(
    "error=",
  );
  returnedGuild = true;
  wrongBot = true;
  await expect(callback(await authorize()).then((response) => response.headers.get("location"))).resolves.toContain(
    "error=",
  );
  expect(pending.size).toBe(0);
});
it("checks workspace rights and revocation again on submit and retries a rolled-back quota failure", async () => {
  await callback(await authorize());
  jest.mocked(workspaceConnections).mockRejectedValueOnce(new ForbiddenError("Removed"));
  await expect(select([first])).resolves.toMatchObject({ status: 403 });
  hideFirst = true;
  await expect(select([first, second])).resolves.toMatchObject({ status: 403 });
  expect(upsertConnectedAccount).not.toHaveBeenCalled();
  hideFirst = false;
  jest.mocked(upsertConnectedAccount).mockResolvedValueOnce().mockRejectedValueOnce(new ForbiddenError("Quota"));
  await expect(select([first, second])).resolves.toMatchObject({ status: 403 });
  expect(pending.has("pick")).toBe(true);
  await expect(select([second])).resolves.toMatchObject({ status: 200 });
});
it("requires current manager status and resolves the runtime token only for the stored channel", async () => {
  const account = {
    platform: "discord",
    accessToken: DISCORD_MANAGED,
    platformAccountId: first,
    tokenMetadata: { ...grant, channelId: first },
  } as unknown as ConnectedAccount;
  const ready = await refreshConnectedAccountIfNeeded(account);
  expect(ready.account.accessToken).toBe(botSecret);
  expect(account.accessToken).toBe(DISCORD_MANAGED);
  await expect(refreshConnectedAccountIfNeeded({ ...account, platformAccountId: second })).resolves.toMatchObject({
    error: expect.any(String),
  });
  manage = false;
  await expect(discordDestinations(grant)).rejects.toThrow();
  await expect(refreshConnectedAccountIfNeeded(account)).resolves.toMatchObject({ error: expect.any(String) });
});
it("keeps CLI and MCP handoffs personal and prevents manual bypass or partial configuration", async () => {
  const link = await start(request("/api/connect/discord?intent=link"));
  const body = await link.json();
  expect(new URL(body.url).searchParams.get("handoffToken")).toBeTruthy();
  expect(getAccountConnectionLinks(actor.user.id).find((entry) => entry.platform === "discord")?.connectionType).toBe(
    "oauth",
  );
  const token = createConnectionHandoff(actor.user.id, "discord");
  await expect(start(request("/api/connect/discord?workspace=team&handoffToken=" + token))).resolves.toMatchObject({
    status: 403,
  });
  await expect(
    manual(request("/api/connect/discord", { botToken: "bypass", channelId: first })),
  ).resolves.toMatchObject({ status: 400 });
  await callback(await authorize("?handoffToken=" + token));
  const saved = await select([first]);
  expect(await saved.json()).toMatchObject({ source: "assistant_handoff" });
  delete process.env.DISCORD_CLIENT_SECRET;
  await expect(start(request("/api/connect/discord"))).resolves.toMatchObject({ status: 400 });
});
