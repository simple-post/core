import crypto from "node:crypto";

import { verifyFarcasterConnection } from "@simple-post/sdk";

import { resolveStoredAccountAlias } from "./oauth.js";

import { getAccountPlatformConfig } from "../account/platforms.js";

import type { AuthProvider, AuthProviderContext } from "./provider.js";
import type { CliConfigV1, OAuthAccountSecretPayload } from "../types.js";
interface FarcasterLoginFlags {
  alias?: string;
  instanceUrl?: string;
  fid?: string;
}
export class FarcasterAuthProvider implements AuthProvider<FarcasterLoginFlags> {
  public readonly platform = "farcaster" as const;
  public async login(flags: FarcasterLoginFlags, context: AuthProviderContext): Promise<CliConfigV1> {
    if (context.secretStore.backend === "file-plain")
      throw new Error("Choose keychain or encrypted storage for Farcaster signers.");
    const ask = async (label: string) =>
      context.prompt.interactive ? (await context.prompt.text(label, { required: true })).trim() : "";
    const instanceUrl =
      flags.instanceUrl?.trim() || process.env.FARCASTER_INSTANCE_URL?.trim() || (await ask("Snapchain HTTPS origin"));
    const fid = flags.fid?.trim() || process.env.FARCASTER_FID?.trim() || (await ask("Farcaster FID"));
    if (
      !context.prompt.interactive &&
      (!instanceUrl ||
        instanceUrl.replace(/\/$/u, "") !== process.env.FARCASTER_INSTANCE_URL?.trim().replace(/\/$/u, "") ||
        fid !== process.env.FARCASTER_FID?.trim())
    ) {
      throw new Error(
        "Set FARCASTER_INSTANCE_URL and FARCASTER_FID to the destination authorized for FARCASTER_SIGNER_KEY.",
      );
    }
    const accessToken = context.prompt.interactive
      ? (
          await context.prompt.secret(
            "Registered Farcaster Ed25519 signer (ed25519:hex) for FID " + fid + " at " + instanceUrl,
          )
        ).trim()
      : process.env.FARCASTER_SIGNER_KEY?.trim();
    if (!accessToken) throw new Error("Provide the registered Farcaster signer key.");
    const credentials = { accessToken, instanceUrl, fid };
    const user = await verifyFarcasterConnection(credentials);
    const id = user.id;
    const alias = await resolveStoredAccountAlias(
      context.prompt,
      context.config.farcaster.accounts,
      this.platform,
      id,
      user.username,
      flags.alias,
    );
    const existing = context.config.farcaster.accounts.find((account) => account.userId === id);
    const now = new Date().toISOString();
    const secretRef = existing?.secretRef ?? `farcaster-account-${crypto.randomUUID()}`;
    const accounts = context.config.farcaster.accounts.filter((account) => account.userId !== id);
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
    return { ...context.config, farcaster: { accounts } };
  }
}
