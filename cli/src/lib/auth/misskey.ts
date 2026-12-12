import { randomUUID } from "node:crypto";

import { verifyMisskeyAccount } from "@simple-post/sdk";

import { resolveStoredAccountAlias } from "./oauth.js";

import type { AuthProvider, AuthProviderContext } from "./provider.js";
import type { CliConfigV1 } from "../types.js";

interface MisskeyLoginFlags {
  alias?: string;
  instanceUrl?: string;
}

export class MisskeyAuthProvider implements AuthProvider<MisskeyLoginFlags> {
  public readonly platform = "misskey";
  public async login(flags: MisskeyLoginFlags, context: AuthProviderContext): Promise<CliConfigV1> {
    const { prompt, config, secretStore } = context;
    const instanceUrl =
      flags.instanceUrl?.trim() ||
      (prompt.interactive
        ? (await prompt.text("Misskey server URL (e.g. https://misskey.io)", { required: true })).trim()
        : process.env.MISSKEY_INSTANCE_URL?.trim());
    if (!instanceUrl) throw new Error("Provide your Misskey server with --instance-url.");
    // Keep an environment token bound to the instance for which it was set.
    const accessToken = prompt.interactive
      ? (await prompt.secret("Misskey access token")).trim()
      : process.env.MISSKEY_ACCESS_TOKEN?.trim();
    if (!accessToken) throw new Error("Set MISSKEY_ACCESS_TOKEN for non-interactive connection.");
    if (
      !prompt.interactive &&
      instanceUrl.replace(/\/$/u, "") !== process.env.MISSKEY_INSTANCE_URL?.trim().replace(/\/$/u, "")
    )
      throw new Error("Set MISSKEY_INSTANCE_URL to the server that issued MISSKEY_ACCESS_TOKEN.");
    const account = await verifyMisskeyAccount({ instanceUrl, accessToken });
    const { username, platformAccountId: userId, displayName } = account;
    const saved = config.misskey.accounts;
    const alias = await resolveStoredAccountAlias(
      prompt,
      saved,
      this.platform,
      userId,
      username.split("@")[0],
      flags.alias,
    );
    const existing = saved.find((item) => item.userId === userId);
    const secretRef = existing?.secretRef ?? `misskey-account-${randomUUID()}`;
    const now = new Date().toISOString();
    await secretStore.write(secretRef, { accessToken });
    const accounts = saved.filter((item) => item.userId !== userId);
    accounts.push({
      alias,
      userId,
      username,
      displayName,
      secretRef,
      settings: { instanceUrl: account.instanceUrl },
      connectedAt: existing?.connectedAt ?? now,
      updatedAt: now,
    });
    prompt.log(`Connected Misskey account "${alias}".`);
    return { ...config, misskey: { accounts } };
  }
}
