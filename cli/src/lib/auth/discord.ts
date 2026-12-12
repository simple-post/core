import crypto from "node:crypto";

import { verifyDiscordConnection } from "@simple-post/sdk";

import { resolveStoredAccountAlias } from "./oauth.js";

import { getAccountPlatformConfig } from "../account/platforms.js";

import type { AuthProvider, AuthProviderContext } from "./provider.js";
import type { CliConfigV1, OAuthAccountSecretPayload } from "../types.js";
interface DiscordLoginFlags {
  alias?: string;
  botToken?: string;
  channelId?: string;
}
export class DiscordAuthProvider implements AuthProvider<DiscordLoginFlags> {
  public readonly platform = "discord" as const;
  public async login(flags: DiscordLoginFlags, context: AuthProviderContext): Promise<CliConfigV1> {
    const channelId =
      flags.channelId?.trim() ||
      (context.prompt.interactive ? await context.prompt.text("Discord channel ID", { required: true }) : "");
    const botToken =
      flags.botToken?.trim() || (context.prompt.interactive ? await context.prompt.secret("Discord bot token") : "");
    const credentials = { channelId, botToken };
    const user = await verifyDiscordConnection(credentials);
    const id = user.id;
    const alias = await resolveStoredAccountAlias(
      context.prompt,
      context.config.discord.accounts,
      this.platform,
      id,
      user.username,
      flags.alias,
    );
    const existing = context.config.discord.accounts.find((account) => account.userId === id);
    const now = new Date().toISOString();
    const secretRef = existing?.secretRef ?? `discord-account-${crypto.randomUUID()}`;
    const accounts = context.config.discord.accounts.filter((account) => account.userId !== id);
    accounts.push({
      alias,
      connectedAt: existing?.connectedAt ?? now,
      displayName: user.displayName,
      username: user.username,
      userId: id,
      secretRef,
      settings: user.metadata,
      updatedAt: now,
    });
    const secret: OAuthAccountSecretPayload = { accessToken: botToken };
    await context.secretStore.write(secretRef, secret);
    context.prompt.log(`Connected ${getAccountPlatformConfig(this.platform).displayName} account "${alias}".`);
    return { ...context.config, discord: { accounts } };
  }
}
