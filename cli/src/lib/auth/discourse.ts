import crypto from "node:crypto";

import { verifyDiscourseConnection } from "@simple-post/sdk";

import { resolveStoredAccountAlias } from "./oauth.js";

import { getAccountPlatformConfig } from "../account/platforms.js";

import type { AuthProvider, AuthProviderContext } from "./provider.js";
import type { CliConfigV1, OAuthAccountSecretPayload } from "../types.js";
interface DiscourseLoginFlags {
  alias?: string;
  apiKey?: string;
  username?: string;
  instanceUrl?: string;
  categoryId?: number;
}
export class DiscourseAuthProvider implements AuthProvider<DiscourseLoginFlags> {
  public readonly platform = "discourse" as const;
  public async login(flags: DiscourseLoginFlags, context: AuthProviderContext): Promise<CliConfigV1> {
    const ask = async (label: string) =>
      context.prompt.interactive ? (await context.prompt.text(label, { required: true })).trim() : "";
    const instanceUrl = flags.instanceUrl?.trim() || (await ask("Forum HTTPS origin"));
    const username = flags.username?.trim() || (await ask("Discourse username"));
    const categoryId = flags.categoryId ?? Number(await ask("Category ID"));
    const apiKey =
      flags.apiKey?.trim() || (context.prompt.interactive ? await context.prompt.secret("Discourse API key") : "");
    const credentials = { instanceUrl, username, categoryId, apiKey };
    const user = await verifyDiscourseConnection(credentials);
    const id = user.id;
    const alias = await resolveStoredAccountAlias(
      context.prompt,
      context.config.discourse.accounts,
      this.platform,
      id,
      user.username,
      flags.alias,
    );
    const existing = context.config.discourse.accounts.find((account) => account.userId === id);
    const now = new Date().toISOString();
    const secretRef = existing?.secretRef ?? `discourse-account-${crypto.randomUUID()}`;
    const accounts = context.config.discourse.accounts.filter((account) => account.userId !== id);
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
    const secret: OAuthAccountSecretPayload = { accessToken: apiKey };
    await context.secretStore.write(secretRef, secret);
    context.prompt.log(`Connected ${getAccountPlatformConfig(this.platform).displayName} account "${alias}".`);
    return { ...context.config, discourse: { accounts } };
  }
}
