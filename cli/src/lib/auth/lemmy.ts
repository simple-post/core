import crypto from "node:crypto";

import { loginLemmy, verifyLemmyConnection } from "@simple-post/sdk";

import { resolveStoredAccountAlias } from "./oauth.js";

import { getAccountPlatformConfig } from "../account/platforms.js";

import type { AuthProvider, AuthProviderContext } from "./provider.js";
import type { CliConfigV1, OAuthAccountSecretPayload } from "../types.js";
interface LemmyLoginFlags {
  alias?: string;
  apiKey?: string;
  username?: string;
  instanceUrl?: string;
  community?: string;
}
export class LemmyAuthProvider implements AuthProvider<LemmyLoginFlags> {
  public readonly platform = "lemmy" as const;
  public async login(flags: LemmyLoginFlags, context: AuthProviderContext): Promise<CliConfigV1> {
    const ask = async (label: string) =>
      context.prompt.interactive ? (await context.prompt.text(label, { required: true })).trim() : "";
    const instanceUrl = flags.instanceUrl?.trim() || (await ask("Your Lemmy home server HTTPS origin"));
    const community = flags.community?.trim() || (await ask("Community, e.g. news@example.org"));
    let accessToken = flags.apiKey?.trim();
    if (!accessToken && context.prompt.interactive) {
      if (await context.prompt.confirm("Use an existing Lemmy session token?", false)) {
        accessToken = await context.prompt.secret("Lemmy session token");
      } else {
        const username = flags.username?.trim() || (await ask("Lemmy username"));
        const password = await context.prompt.secret("Lemmy password for " + instanceUrl);
        const totp = (await context.prompt.confirm("Is two-factor authentication enabled?", false))
          ? await context.prompt.secret("Authenticator code")
          : undefined;
        accessToken = await loginLemmy({ instanceUrl, username, password, totp });
      }
    }
    if (!instanceUrl || !community || !accessToken)
      throw new Error("Provide a Lemmy instance URL, community and session token.");
    const user = await verifyLemmyConnection({ instanceUrl, community, accessToken });
    if (user.restricted) throw new Error("Only moderators can post to this Lemmy community.");
    const id = user.id;
    const alias = await resolveStoredAccountAlias(
      context.prompt,
      context.config.lemmy.accounts,
      this.platform,
      id,
      user.username,
      flags.alias,
    );
    const existing = context.config.lemmy.accounts.find((account) => account.userId === id);
    const now = new Date().toISOString();
    const secretRef = existing?.secretRef ?? `lemmy-account-${crypto.randomUUID()}`;
    const accounts = context.config.lemmy.accounts.filter((account) => account.userId !== id);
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
    const secret: OAuthAccountSecretPayload = { accessToken };
    await context.secretStore.write(secretRef, secret);
    context.prompt.log(`Connected ${getAccountPlatformConfig(this.platform).displayName} account "${alias}".`);
    return { ...context.config, lemmy: { accounts } };
  }
}
