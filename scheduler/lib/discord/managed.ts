import { z } from "zod";

// Discord's advanced bot authorization grant associates one guild with the
// code exchange. The bot token is an operator secret, never an OAuth result.
export const DISCORD_MANAGED = "simplepost:discord:managed:v1";
const VIEW = BigInt(1 << 10);
const SEND = BigInt(1 << 11);
const HISTORY = BigInt(1 << 16);
const ATTACH = BigInt(1 << 15);
const REACT = BigInt(1 << 6);
const ADMIN = BigInt(1 << 3);
const MANAGE_GUILD = BigInt(1 << 5);
const REQUIRED = VIEW | SEND | HISTORY | ATTACH | REACT;
export const discordPermissions = REQUIRED.toString();
export const snowflake = z.string().regex(/^[1-9]\d{14,19}$/u);
const bits = z
  .string()
  .regex(/^\d{1,32}$/u)
  .transform(BigInt);
const user = z.object({ id: snowflake, username: z.string().min(1), bot: z.boolean().optional() });
const member = z.object({
  user,
  roles: z.array(snowflake),
  pending: z.boolean().optional(),
  communication_disabled_until: z.string().nullable().optional(),
});
const guild = z.object({
  id: snowflake,
  owner_id: snowflake,
  name: z.string().min(1),
  roles: z.array(z.object({ id: snowflake, permissions: bits })),
});
const channel = z.object({
  id: snowflake,
  guild_id: snowflake,
  name: z.string().min(1),
  type: z.union([z.literal(0), z.literal(5)]),
  permission_overwrites: z.array(
    z.object({
      id: snowflake,
      type: z.union([z.literal(0), z.literal(1)]),
      allow: bits,
      deny: bits,
    }),
  ),
});
const managedGrant = z.object({ botId: snowflake, guildId: snowflake, installerId: snowflake });
export type DiscordGrant = z.infer<typeof managedGrant>;
type DiscordGuild = z.infer<typeof guild>;
type DiscordMember = z.infer<typeof member>;
type DiscordChannel = z.infer<typeof channel>;

export function discordMode() {
  const values = [process.env.DISCORD_CLIENT_ID, process.env.DISCORD_CLIENT_SECRET, process.env.DISCORD_APP_BOT_TOKEN];
  if (!values.some(Boolean)) return "manual";
  if (!values.every((value) => value && !/\s/u.test(value)) || !snowflake.safeParse(values[0]).success)
    return "incomplete";
  return "managed";
}

function configured() {
  if (discordMode() !== "managed") throw new Error("Discord installation is unavailable.");
  return {
    id: process.env.DISCORD_CLIENT_ID!,
    secret: process.env.DISCORD_CLIENT_SECRET!,
    token: process.env.DISCORD_APP_BOT_TOKEN!,
  };
}

async function request(path: string, init: RequestInit, signal?: AbortSignal): Promise<unknown> {
  const timeout = AbortSignal.timeout(10_000);
  const response = await fetch("https://discord.com/api/v10" + path, {
    ...init,
    headers: { "User-Agent": "DiscordBot (https://simplepost.social, 1.0)", ...init.headers },
    cache: "no-store",
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) throw new Error("Discord did not confirm access.");
  return response.json();
}

export async function exchangeDiscordCode(code: string, redirectUri: string): Promise<DiscordGrant> {
  const config = configured();
  const raw = await request("/oauth2/token", {
    method: "POST",
    body: new URLSearchParams({
      client_id: config.id,
      client_secret: config.secret,
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
    }),
  });
  // Require Code Grant in Discord's Bot settings. Never use guild_id or
  // permissions from the redirect query, which are editable by the browser.
  const grant = z
    .object({
      guild: z.object({ id: snowflake }),
      access_token: z.string().min(1),
      token_type: z.string().regex(/^Bearer$/iu),
      scope: z.string(),
    })
    .parse(raw);
  if (!grant.scope.split(/\s+/u).includes("identify")) throw new Error("Missing Discord identity grant.");
  const identity = user.parse(
    await request("/users/@me", { headers: { Authorization: "Bearer " + grant.access_token } }),
  );
  if (identity.bot || identity.id === config.id) throw new Error("A Discord user is required.");
  return { guildId: grant.guild.id, installerId: identity.id, botId: config.id };
}

function principal(server: DiscordGuild, person: DiscordMember) {
  const timeout = person.communication_disabled_until;
  if (person.pending || (timeout && !(Date.parse(timeout) <= Date.now())))
    throw new Error("Discord member restricted.");
  const roles = new Set([server.id, ...person.roles]);
  let permissions = BigInt(0);
  const found = new Set<string>();
  for (const role of server.roles) {
    if (roles.has(role.id)) {
      permissions |= role.permissions;
      found.add(role.id);
    }
  }
  if (found.size !== roles.size) throw new Error("Discord roles changed.");
  const admin = server.owner_id === person.user.id || (permissions & ADMIN) !== BigInt(0);
  return { id: person.user.id, roles, permissions, admin };
}

// Apply overwrites in Discord order. All matching role overwrites are combined
// before applying the member-specific allow and deny masks.
function allowed(serverId: string, destination: DiscordChannel, actor: ReturnType<typeof principal>) {
  if (actor.admin) return true;
  const masks = Array.from({ length: 3 }, () => ({ allow: BigInt(0), deny: BigInt(0) }));
  for (const overwrite of destination.permission_overwrites) {
    let mask;
    if (overwrite.type === 1 && overwrite.id === actor.id) mask = masks[2];
    else if (overwrite.type === 0 && overwrite.id === serverId) mask = masks[0];
    else if (overwrite.type === 0 && actor.roles.has(overwrite.id)) mask = masks[1];
    if (mask) {
      mask.allow |= overwrite.allow;
      mask.deny |= overwrite.deny;
    }
  }
  let effective = actor.permissions;
  for (const { allow, deny } of masks) effective = (effective & ~deny) | allow;
  return (effective & REQUIRED) === REQUIRED;
}

async function inspect(grant: DiscordGrant, signal?: AbortSignal) {
  const { guildId, installerId, botId } = managedGrant.parse(grant);
  const config = configured();
  if (botId !== config.id || botId === installerId) throw new Error("Discord application changed.");
  const get = (path: string) => request(path, { headers: { Authorization: "Bot " + config.token } }, signal);
  const path = "/guilds/" + guildId;
  const identity = user.parse(await get("/users/@me"));
  if (!identity.bot || identity.id !== botId) throw new Error("Discord bot identity mismatch.");
  const [server, installer, bot] = await Promise.all([
    get(path).then((value) => guild.parse(value)),
    get(path + "/members/" + installerId).then((value) => member.parse(value)),
    get(path + "/members/" + botId).then((value) => member.parse(value)),
  ]);
  if (
    server.id !== guildId ||
    installer.user.id !== installerId ||
    installer.user.bot ||
    bot.user.id !== botId ||
    !bot.user.bot
  )
    throw new Error("Discord membership mismatch.");
  const human = principal(server, installer);
  if (!human.admin && !(human.permissions & MANAGE_GUILD)) throw new Error("Discord server management required.");
  const robot = principal(server, bot);
  const channels = z.array(z.unknown()).parse(await get(path + "/channels"));
  const accounts = [];
  for (const raw of channels) {
    const checked = channel.safeParse(raw);
    if (!checked.success || checked.data.guild_id !== guildId) continue;
    const destination = checked.data;
    if (!allowed(guildId, destination, human) || !allowed(guildId, destination, robot)) continue;
    accounts.push({ id: destination.id, name: "#" + destination.name, username: identity.username });
  }
  accounts.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return { accounts, guildName: server.name };
}

// Share simultaneous lookups for the same installer only. No cached permissions
// survive the request, including after a role is revoked or the bot is removed.
const checking = new Map<string, ReturnType<typeof inspect>>();
export function discordDestinations(grant: DiscordGrant, signal?: AbortSignal) {
  if (signal) return inspect(grant, signal);
  const key = JSON.stringify([grant.guildId, grant.installerId, grant.botId]);
  let request = checking.get(key);
  if (!request) {
    request = inspect(grant).finally(() => checking.delete(key));
    checking.set(key, request);
  }
  return request;
}

// A database account holds an encrypted reference. Resolve the operator token
// only after checking the original installer and the exact channel again.
export async function discordRuntimeToken(metadata: unknown, channelId: string, signal?: AbortSignal) {
  const saved = managedGrant.extend({ channelId: snowflake }).parse(metadata);
  if (saved.channelId !== channelId) throw new Error("Discord channel mismatch.");
  const { accounts } = await discordDestinations(saved, signal);
  if (!accounts.some((account) => account.id === channelId)) throw new Error("Discord access revoked.");
  return configured().token;
}
