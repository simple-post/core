import { randomUUID } from "node:crypto";

import { connectPeerTube } from "@simple-post/sdk";

import { resolveStoredAccountAlias } from "./oauth.js";

import type { AuthProvider, AuthProviderContext } from "./provider.js";
import type { CliConfigV1, OAuthAccountSecretPayload } from "../types.js";

export function peerTubeSecret(
  tokens: { accessToken: string; refreshToken: string; expiresAt: Date; refreshTokenExpiresAt: Date },
  destination: Record<string, unknown>,
): OAuthAccountSecretPayload {
  return {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    expiresAt: Math.floor(tokens.expiresAt.getTime() / 1000),
    refreshTokenExpiresAt: Math.floor(tokens.refreshTokenExpiresAt.getTime() / 1000),
    tokenMetadata: destination,
  };
}

interface PeerTubeLoginFlags {
  alias?: string;
  instanceUrl?: string;
  channelName?: string;
}

export class PeerTubeAuthProvider implements AuthProvider<PeerTubeLoginFlags> {
  public readonly platform = "peertube";
  public async login(
    flags: PeerTubeLoginFlags,
    { config, prompt, secretStore }: AuthProviderContext,
  ): Promise<CliConfigV1> {
    const instanceUrl =
      flags.instanceUrl?.trim() ||
      (prompt.interactive
        ? (await prompt.text("PeerTube HTTPS server URL", { required: true })).trim()
        : process.env.PEERTUBE_INSTANCE_URL?.trim());
    const channelName =
      flags.channelName?.trim() ||
      (prompt.interactive
        ? (await prompt.text("PeerTube channel name (without @server)", { required: true })).trim()
        : process.env.PEERTUBE_CHANNEL_NAME?.trim());
    if (!instanceUrl || !channelName) throw new Error("Provide your PeerTube instance and channel name.");
    if (
      !prompt.interactive &&
      (instanceUrl.replace(/\/$/u, "") !== process.env.PEERTUBE_INSTANCE_URL?.trim().replace(/\/$/u, "") ||
        channelName !== process.env.PEERTUBE_CHANNEL_NAME?.trim())
    )
      throw new Error(
        "Set matching PEERTUBE_INSTANCE_URL and PEERTUBE_CHANNEL_NAME before non-interactive connection.",
      );
    const refreshToken = prompt.interactive
      ? (await prompt.secret("Dedicated PeerTube refresh token from /api/v1/users/token")).trim()
      : process.env.PEERTUBE_REFRESH_TOKEN?.trim();
    if (!refreshToken) throw new Error("Set PEERTUBE_REFRESH_TOKEN for non-interactive connection.");
    const profile = await connectPeerTube({ instanceUrl, channelName, refreshToken });
    const { username, displayName, platformAccountId: userId } = profile;
    const saved = config.peertube.accounts;
    const alias = await resolveStoredAccountAlias(prompt, saved, this.platform, userId, channelName, flags.alias);
    const previous = saved.find((item) => item.userId === userId);
    const secretRef = previous?.secretRef ?? `peertube-account-${randomUUID()}`;
    const now = new Date().toISOString();
    await secretStore.write(secretRef, peerTubeSecret(profile, profile.destination));
    const accounts = saved.filter((item) => item.userId !== userId);
    accounts.push({
      alias,
      userId,
      username,
      displayName,
      secretRef,
      connectedAt: previous?.connectedAt ?? now,
      updatedAt: now,
    });
    prompt.log(`Connected PeerTube channel "${alias}".`);
    return { ...config, peertube: { accounts } };
  }
}
