import crypto from "node:crypto";

import { verifySlackConnection } from "@simple-post/sdk";

import { resolveStoredAccountAlias } from "./oauth.js";

import { getAccountPlatformConfig } from "../account/platforms.js";

import type { AuthProvider, AuthProviderContext } from "./provider.js";
import type { CliConfigV1, OAuthAccountSecretPayload } from "../types.js";
interface SlackLoginFlags {
  alias?: string;
  botToken?: string;
  teamId?: string;
  privateChannel?: boolean;
  channelId?: string;
}
export class SlackAuthProvider implements AuthProvider<SlackLoginFlags> {
  public readonly platform = "slack" as const;
  public async login(flags: SlackLoginFlags, context: AuthProviderContext): Promise<CliConfigV1> {
    if (context.secretStore.backend === "file-plain")
      throw new Error("Choose keychain or encrypted storage for Slack bot tokens.");
    if (flags.botToken) throw new Error("Use the masked prompt or SLACK_BOT_TOKEN for Slack.");
    const teamId =
      flags.teamId?.trim() ||
      process.env.SLACK_TEAM_ID?.trim() ||
      (context.prompt.interactive ? await context.prompt.text("Slack workspace ID (T…)", { required: true }) : "");
    const channelId =
      flags.channelId?.trim() ||
      process.env.SLACK_CHANNEL_ID?.trim() ||
      (context.prompt.interactive ? await context.prompt.text("Slack channel ID (C… or G…)", { required: true }) : "");
    if (!teamId || !channelId) throw new Error("Supply --team-id and --channel-id.");
    const isPrivate =
      flags.privateChannel ||
      process.env.SLACK_PRIVATE_CHANNEL === "true" ||
      (context.prompt.interactive && (await context.prompt.confirm("Is this a private channel?", false)));
    const botToken = context.prompt.interactive
      ? await context.prompt.secret("Slack bot token (xoxb-)")
      : process.env.SLACK_BOT_TOKEN?.trim();
    if (!botToken) throw new Error("Set SLACK_BOT_TOKEN for a non-interactive connection.");
    const credentials = { channelId, teamId, botToken, isPrivate };
    const user = await verifySlackConnection(credentials);
    if (context.prompt.interactive && !(await context.prompt.confirm("Connect " + user.displayName + "?", false)))
      throw new Error("Slack connection cancelled.");
    const id = user.id;
    const alias = await resolveStoredAccountAlias(
      context.prompt,
      context.config.slack.accounts,
      this.platform,
      id,
      user.username,
      flags.alias,
    );
    const existing = context.config.slack.accounts.find((account) => account.userId === id);
    const now = new Date().toISOString();
    const secretRef = existing?.secretRef ?? `slack-account-${crypto.randomUUID()}`;
    const accounts = context.config.slack.accounts.filter((account) => account.userId !== id);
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
    return { ...context.config, slack: { accounts } };
  }
}
