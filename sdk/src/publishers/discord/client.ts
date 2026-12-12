import { PostError, PostErrorType } from "../../types";

import type { DiscordOptionsWithCredentials } from "../../types/post";

export type DiscordCredentials = DiscordOptionsWithCredentials["credentials"];
export function isSnowflake(value: unknown): value is string {
  return typeof value === "string" && /^[1-9]\d{14,19}$/u.test(value);
}

export class DiscordError extends Error {
  readonly response: { status: number };
  constructor(status: number) {
    const reasons: Record<number, string> = {
      429: "Discord rate limit reached. Try again later.",
      401: "Discord rejected the bot token.",
      403: "Discord denied access. Check the bot’s channel permissions.",
      404: "Discord could not find this channel or message.",
    };
    super(
      reasons[status] ??
        (status >= 400 && status < 500 ? "Discord rejected this request." : "Discord did not confirm the request."),
    );
    this.response = { status };
  }
}

export async function discordRequest(
  credentials: DiscordCredentials,
  path: string,
  init: NonNullable<Parameters<typeof fetch>[1]> = {},
): Promise<unknown> {
  const { channelId, botToken } = credentials;
  if (!isSnowflake(channelId) || !botToken || /\s/u.test(botToken)) throw new DiscordError(401);
  const timeout = AbortSignal.timeout(init.body instanceof FormData ? 60_000 : 15_000);
  const response = await fetch(`https://discord.com/api/v10${path}`, {
    ...init,
    redirect: "error",
    signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
    headers: {
      Authorization: `Bot ${botToken}`,
      "User-Agent": "DiscordBot (https://simplepost.social, 1.0)",
      ...(typeof init.body === "string" && { "Content-Type": "application/json" }),
    },
  }).catch(() => {
    throw new DiscordError(0);
  });
  if (!response.ok) throw new DiscordError(response.status);
  if (response.status === 204) return null;
  return response.json().catch(() => {
    throw new DiscordError(0);
  });
}

export async function discordChannel(credentials: DiscordCredentials, signal?: AbortSignal) {
  const channel = (await discordRequest(credentials, `/channels/${credentials.channelId}`, { signal })) as {
    id?: string;
    guild_id?: string;
    type?: number;
    name?: string;
  } | null;
  if (
    !channel ||
    channel.id !== credentials.channelId ||
    !isSnowflake(channel.guild_id) ||
    (channel.type !== 0 && channel.type !== 5) ||
    !channel.name
  )
    throw new PostError(PostErrorType.CREDENTIALS_ERROR, "Choose a Discord server text or announcement channel.");
  return { guildId: channel.guild_id, name: channel.name };
}

export async function verifyDiscordConnection(credentials: DiscordCredentials) {
  const bot = (await discordRequest(credentials, "/users/@me")) as {
    id?: string;
    bot?: boolean;
    username?: string;
  } | null;
  if (!bot?.bot || !isSnowflake(bot.id) || !bot.username) throw new DiscordError(401);
  const channel = await discordChannel(credentials);
  return {
    id: credentials.channelId,
    username: bot.username,
    displayName: `#${channel.name} · ${bot.username}`,
    metadata: { guildId: channel.guildId, botId: bot.id },
  };
}

export function messageUrl(guild: unknown, channel: string, id: string) {
  return isSnowflake(guild) ? `https://discord.com/channels/${guild}/${channel}/${id}` : undefined;
}

export const noMentions = { parse: [], replied_user: false };
