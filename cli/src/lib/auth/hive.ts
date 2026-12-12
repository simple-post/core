import crypto from "node:crypto";

import { verifyHiveConnection } from "@simple-post/sdk";

import { resolveStoredAccountAlias } from "./oauth.js";

import { getAccountPlatformConfig } from "../account/platforms.js";

import type { AuthProvider, AuthProviderContext } from "./provider.js";
import type { CliConfigV1, OAuthAccountSecretPayload } from "../types.js";
interface HiveLoginFlags {
  alias?: string;
  username?: string;
}
export class HiveAuthProvider implements AuthProvider<HiveLoginFlags> {
  public readonly platform = "hive" as const;
  public async login(flags: HiveLoginFlags, context: AuthProviderContext): Promise<CliConfigV1> {
    if (context.config.storage?.backend === "file-plain")
      throw new Error("Use encrypted CLI storage or the system keychain for Hive posting keys.");
    const username = (
      flags.username?.trim() ||
      process.env.HIVE_USERNAME?.trim() ||
      (context.prompt.interactive ? await context.prompt.text("Hive username", { required: true }) : "")
    )
      .trim()
      .toLowerCase()
      .replace(/^@/u, "");
    if (!username || (!context.prompt.interactive && username !== process.env.HIVE_USERNAME?.trim()))
      throw new Error("Set HIVE_USERNAME to the account authorized for HIVE_POSTING_KEY.");
    const postingKey = context.prompt.interactive
      ? (
          await context.prompt.secret(
            "Dedicated Hive posting key only. Never enter an owner, active or memo key or master password.",
          )
        ).trim()
      : process.env.HIVE_POSTING_KEY?.trim();
    if (!postingKey) throw new Error("Provide your dedicated Hive posting key.");
    const user = await verifyHiveConnection({ username, postingKey });
    const id = user.id;
    const alias = await resolveStoredAccountAlias(
      context.prompt,
      context.config.hive.accounts,
      this.platform,
      id,
      user.username,
      flags.alias,
    );
    const existing = context.config.hive.accounts.find((account) => account.userId === id);
    const now = new Date().toISOString();
    const secretRef = existing?.secretRef ?? `hive-account-${crypto.randomUUID()}`;
    const accounts = context.config.hive.accounts.filter((account) => account.userId !== id);
    accounts.push({
      alias,
      connectedAt: existing?.connectedAt ?? now,
      displayName: user.displayName,
      username: user.username,
      userId: id,
      secretRef,
      updatedAt: now,
    });
    const secret: OAuthAccountSecretPayload = { accessToken: postingKey };
    await context.secretStore.write(secretRef, secret);
    context.prompt.log(`Connected ${getAccountPlatformConfig(this.platform).displayName} account "${alias}".`);
    return { ...context.config, hive: { accounts } };
  }
}
