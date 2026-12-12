import crypto from "node:crypto";

import { connectNostrSigner, verifyNostrConnection } from "@simple-post/sdk";

import { resolveStoredAccountAlias } from "./oauth.js";

import { getAccountPlatformConfig } from "../account/platforms.js";

import type { AuthProvider, AuthProviderContext } from "./provider.js";
import type { CliConfigV1, OAuthAccountSecretPayload } from "../types.js";
interface NostrLoginFlags {
  alias?: string;
  relays?: string;
}
export class NostrAuthProvider implements AuthProvider<NostrLoginFlags> {
  public readonly platform = "nostr" as const;
  public async login(flags: NostrLoginFlags, context: AuthProviderContext): Promise<CliConfigV1> {
    if (context.secretStore.backend === "file-plain")
      throw new Error("Nostr requires the OS keychain or encrypted file storage.");
    const supplied =
      flags.relays?.trim() ||
      process.env.NOSTR_RELAYS?.trim() ||
      (context.prompt.interactive
        ? await context.prompt.text("Public wss:// relays, separated by commas", { required: true })
        : "");
    const relays = supplied.split(",").map((value) => value.trim());
    if (!supplied || relays.length > 3 || relays.some((value) => !/^wss:\/\//iu.test(value)))
      throw new Error("Set one to three Nostr relays with --relays.");
    if (!context.prompt.interactive && supplied !== process.env.NOSTR_RELAYS?.trim())
      throw new Error("Set NOSTR_RELAYS alongside NOSTR_BUNKER_URL or NOSTR_SOCIAL_NSEC.");
    if (
      context.prompt.interactive &&
      !(await context.prompt.confirm(
        "Authorize your signer for public notes and reactions? Never use a wallet or shared key.",
        false,
      ))
    )
      throw new Error("Nostr connection cancelled.");
    const pairing = context.prompt.interactive
      ? (await context.prompt.secret("Nostr signer link (bunker://) or dedicated local nsec")).trim()
      : process.env.NOSTR_BUNKER_URL?.trim() || process.env.NOSTR_SOCIAL_NSEC?.trim();
    const accessToken = pairing?.startsWith("bunker://") ? await connectNostrSigner(pairing) : pairing;
    if (!accessToken) throw new Error("Set NOSTR_BUNKER_URL or NOSTR_SOCIAL_NSEC for a non-interactive connection.");
    const credentials = { accessToken, relays };
    const user = await verifyNostrConnection(credentials);
    const id = user.id;
    const alias = await resolveStoredAccountAlias(
      context.prompt,
      context.config.nostr.accounts,
      this.platform,
      id,
      user.username.slice(0, 14),
      flags.alias,
    );
    const existing = context.config.nostr.accounts.find((account) => account.userId === id);
    const now = new Date().toISOString();
    const secretRef = existing?.secretRef ?? `nostr-account-${crypto.randomUUID()}`;
    const accounts = context.config.nostr.accounts.filter((account) => account.userId !== id);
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
    return { ...context.config, nostr: { accounts } };
  }
}
