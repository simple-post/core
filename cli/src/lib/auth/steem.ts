import { randomUUID } from "node:crypto";

import { verifySteemAccount } from "@simple-post/sdk";

import { resolveStoredAccountAlias } from "./oauth.js";

import type { AuthProvider, AuthProviderContext } from "./provider.js";
import type { CliConfigV1 } from "../types.js";

interface SteemLoginFlags {
  alias?: string;
  username?: string;
}

export class SteemAuthProvider implements AuthProvider<SteemLoginFlags> {
  public readonly platform = "steem";

  public async login(
    flags: SteemLoginFlags,
    { config, secretStore, prompt }: AuthProviderContext,
  ): Promise<CliConfigV1> {
    if (secretStore.backend === "file-plain")
      throw new Error("Choose keychain or encrypted storage before connecting Steem.");
    const username =
      flags.username?.trim() ||
      (prompt.interactive
        ? (await prompt.text("Steem username without @", { required: true })).trim()
        : process.env.STEEM_USERNAME?.trim());
    if (!username) throw new Error("Enter a Steem username with --username or STEEM_USERNAME.");
    if (!prompt.interactive && process.env.STEEM_USERNAME && username !== process.env.STEEM_USERNAME.trim())
      throw new Error("The Steem username does not match STEEM_USERNAME.");
    const postingKey = prompt.interactive
      ? (
          await prompt.secret(
            "Dedicated Steem private posting key only. Never enter your master password, active, owner or memo key.",
          )
        ).trim()
      : process.env.STEEM_POSTING_KEY?.trim();
    if (!postingKey) throw new Error("Set STEEM_POSTING_KEY for non-interactive connection.");
    const { platformAccountId: userId } = await verifySteemAccount({ username, postingKey });
    const accounts = config.steem.accounts;
    const alias = await resolveStoredAccountAlias(prompt, accounts, this.platform, userId, username, flags.alias);
    const previous = accounts.find((item) => item.userId === userId);
    const secretRef = previous?.secretRef ?? `steem-account-${randomUUID()}`;
    const now = new Date().toISOString();
    await secretStore.write(secretRef, { accessToken: postingKey });
    const connected = {
      alias,
      userId,
      username,
      displayName: username,
      secretRef,
      connectedAt: previous?.connectedAt ?? now,
      updatedAt: now,
    };
    prompt.log(`Connected Steem account "${alias}". Posts and replies are public and permanent.`);
    return { ...config, steem: { accounts: [...accounts.filter((item) => item.userId !== userId), connected] } };
  }
}
