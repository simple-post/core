import { randomUUID } from "node:crypto";

import { verifyVimeoAccount } from "@simple-post/sdk";

import { resolveStoredAccountAlias } from "./oauth.js";

import type { AuthProvider, AuthProviderContext } from "./provider.js";
import type { CliConfigV1 } from "../types.js";

export interface VimeoLoginFlags {
  alias?: string;
}

export class VimeoAuthProvider implements AuthProvider<VimeoLoginFlags> {
  public readonly platform = "vimeo";

  public async login(flags: VimeoLoginFlags, context: AuthProviderContext): Promise<CliConfigV1> {
    const { config, secretStore, prompt } = context;
    const accessToken =
      process.env.VIMEO_ACCESS_TOKEN?.trim() ||
      (prompt.interactive ? await prompt.secret("Authenticated personal access token from Vimeo → My Apps") : "");
    if (!accessToken) throw new Error("Set VIMEO_ACCESS_TOKEN to connect Vimeo non-interactively.");
    const profile = await verifyVimeoAccount(accessToken);
    if (!profile.scope.split(" ").includes("interact"))
      throw new Error("Enable Vimeo's interact scope for Inbox replies.");
    const accounts = config.vimeo.accounts;
    const alias = await resolveStoredAccountAlias(
      prompt,
      accounts,
      this.platform,
      profile.id,
      profile.name,
      flags.alias,
    );
    const previous = accounts.find((item) => item.userId === profile.id);
    const secretRef = previous?.secretRef ?? `vimeo-account-${randomUUID()}`;
    const now = new Date().toISOString();
    await secretStore.write(secretRef, { accessToken });
    const connected = {
      alias,
      userId: profile.id,
      displayName: profile.name.replaceAll(/\p{Cc}/gu, " "),
      secretRef,
      connectedAt: previous?.connectedAt ?? now,
      updatedAt: now,
    };
    prompt.log(`Connected Vimeo account "${alias}".`);
    return { ...config, vimeo: { accounts: [...accounts.filter((item) => item.userId !== profile.id), connected] } };
  }
}
