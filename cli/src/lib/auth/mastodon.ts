import { randomUUID } from "node:crypto";

import { verifyMastodonAccount } from "@simple-post/sdk";

import { resolveStoredAccountAlias } from "./oauth.js";

import type { AuthProvider, AuthProviderContext } from "./provider.js";
import type { CliConfigV1 } from "../types.js";

interface MastodonLoginFlags {
  alias?: string;
  instanceUrl?: string;
}

export class MastodonAuthProvider implements AuthProvider<MastodonLoginFlags> {
  public readonly platform = "mastodon";
  public async login(flags: MastodonLoginFlags, context: AuthProviderContext): Promise<CliConfigV1> {
    const { prompt, config, secretStore } = context;
    const instanceUrl =
      flags.instanceUrl?.trim() ||
      (prompt.interactive
        ? (await prompt.text("Mastodon server URL (e.g. https://mastodon.social)", { required: true })).trim()
        : process.env.MASTODON_INSTANCE_URL?.trim());
    if (!instanceUrl) throw new Error("Provide your Mastodon server with --instance-url.");
    // Keep an environment token bound to the instance for which it was set.
    const accessToken = prompt.interactive
      ? (await prompt.secret("Mastodon access token")).trim()
      : process.env.MASTODON_ACCESS_TOKEN?.trim();
    if (!accessToken) throw new Error("Set MASTODON_ACCESS_TOKEN for non-interactive connection.");
    if (
      !prompt.interactive &&
      process.env.MASTODON_INSTANCE_URL &&
      instanceUrl.replace(/\/$/u, "") !== process.env.MASTODON_INSTANCE_URL.trim().replace(/\/$/u, "")
    )
      throw new Error("The requested server differs from MASTODON_INSTANCE_URL.");
    const account = await verifyMastodonAccount({ instanceUrl, accessToken });
    const { username, platformAccountId: userId, displayName } = account;
    const saved = config.mastodon.accounts;
    const alias = await resolveStoredAccountAlias(
      prompt,
      saved,
      this.platform,
      userId,
      username.split("@")[0],
      flags.alias,
    );
    const existing = saved.find((item) => item.userId === userId);
    const secretRef = existing?.secretRef ?? `mastodon-account-${randomUUID()}`;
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
    prompt.log(`Connected Mastodon account "${alias}".`);
    return { ...config, mastodon: { accounts } };
  }
}
