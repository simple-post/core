import { PostError, PostErrorType, refreshPeerTube } from "@simple-post/sdk";

import {
  assertCliPlatformSupported,
  getAccountPlatformConfig,
  getClientIdEnvVar,
  getClientSecretEnvVar,
  isAccountPlatform,
} from "./account/platforms.js";
import { peerTubeSecret } from "./auth/peertube.js";
import { refreshTikTokCredentials } from "./auth/tiktok.js";

import type { AccountPlatform } from "./account/platforms.js";
import type { SecretStore } from "./secrets.js";
import type { CliConfigV1, OAuthAccountSecretPayload, ResolvedStoredAccount } from "./types.js";
import type { Platform, Post, PostOptions } from "@simple-post/sdk";

export type AccountSelections = Partial<Record<Platform, string[]>>;

const TIKTOK_TOKEN_BUFFER_SEC = 5 * 60;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseOAuthAccountSecret(payload: unknown, platform: AccountPlatform): OAuthAccountSecretPayload {
  if (!isObject(payload) || typeof payload.accessToken !== "string") {
    throw new Error(`Stored ${getAccountPlatformConfig(platform).displayName} account secret is missing or malformed.`);
  }

  const tokenMetadata = isObject(payload.tokenMetadata) ? payload.tokenMetadata : undefined;
  return {
    accessToken: payload.accessToken,
    ...(typeof payload.refreshToken === "string" ? { refreshToken: payload.refreshToken } : {}),
    ...(typeof payload.expiresAt === "number" ? { expiresAt: payload.expiresAt } : {}),
    ...(typeof payload.refreshTokenExpiresAt === "number"
      ? { refreshTokenExpiresAt: payload.refreshTokenExpiresAt }
      : {}),
    ...(tokenMetadata ? { tokenMetadata } : {}),
  };
}

function needsTikTokRefresh(secret: OAuthAccountSecretPayload): boolean {
  return (secret.expiresAt ?? 0) <= Date.now() / 1000 + TIKTOK_TOKEN_BUFFER_SEC;
}

function getStoredClientId(platform: AccountPlatform, secret: OAuthAccountSecretPayload): string {
  const stored = secret.tokenMetadata?.clientId;
  if (typeof stored === "string" && stored) {
    return stored;
  }

  const fromEnv = process.env[getClientIdEnvVar(platform)];
  if (fromEnv) {
    return fromEnv;
  }

  throw new Error(
    `The stored ${getAccountPlatformConfig(platform).displayName} account does not record its OAuth client ID. Set ${getClientIdEnvVar(platform)} or reconnect the account.`,
  );
}

function buildStoredAccountPostOptions(
  platform: AccountPlatform,
  metadata: ResolvedStoredAccount["metadata"],
  secret: OAuthAccountSecretPayload,
): PostOptions {
  switch (platform) {
    case "x": {
      if (!secret.refreshToken || typeof secret.expiresAt !== "number") {
        throw new Error(
          `Stored X account "${metadata.alias}" is missing refresh token details. Reconnect the account.`,
        );
      }

      return {
        x: {
          credentials: {
            accessToken: secret.accessToken,
            clientId: getStoredClientId("x", secret),
            expiresAt: secret.expiresAt,
            refreshToken: secret.refreshToken,
          },
        },
      };
    }
    case "facebook": {
      return {
        facebook: {
          credentials: {
            pageAccessToken: secret.accessToken,
            pageId: metadata.userId,
          },
        },
      };
    }
    case "instagram": {
      const graphApi =
        secret.tokenMetadata?.graphApi === "facebook" || secret.tokenMetadata?.graphApi === "instagram"
          ? secret.tokenMetadata.graphApi
          : undefined;
      return {
        instagram: {
          credentials: {
            accessToken: secret.accessToken,
            businessAccountId: metadata.userId,
            ...(graphApi ? { graphApi } : {}),
            ...(typeof secret.expiresAt === "number" ? { expiresAt: secret.expiresAt } : {}),
          },
        },
      };
    }
    case "tiktok": {
      return {
        tiktok: {
          credentials: {
            accessToken: secret.accessToken,
          },
        },
      };
    }
    case "bluesky": {
      const tokenMetadata = secret.tokenMetadata ?? {};
      const pdsUrl = typeof tokenMetadata.pdsUrl === "string" ? tokenMetadata.pdsUrl : undefined;
      if (!pdsUrl) {
        throw new Error(`Stored Bluesky account "${metadata.alias}" is missing its PDS URL. Reconnect the account.`);
      }

      return {
        bluesky: {
          credentials: {
            accessToken: secret.accessToken,
            clientId: getStoredClientId("bluesky", secret),
            did: metadata.userId,
            ...(typeof tokenMetadata.dpopPrivateJwk === "object" && tokenMetadata.dpopPrivateJwk
              ? { dpopPrivateJwk: tokenMetadata.dpopPrivateJwk as Record<string, unknown> }
              : {}),
            ...(typeof tokenMetadata.dpopPublicJwk === "object" && tokenMetadata.dpopPublicJwk
              ? { dpopPublicJwk: tokenMetadata.dpopPublicJwk as Record<string, unknown> }
              : {}),
            ...(typeof secret.expiresAt === "number" ? { expiresAt: secret.expiresAt } : {}),
            pdsUrl,
            ...(secret.refreshToken ? { refreshToken: secret.refreshToken } : {}),
            ...(typeof tokenMetadata.tokenUrl === "string" ? { tokenUrl: tokenMetadata.tokenUrl } : {}),
          },
        },
      };
    }
    case "threads": {
      return {
        threads: {
          credentials: {
            accessToken: secret.accessToken,
            userId: metadata.userId,
          },
        },
      };
    }
    case "linkedin": {
      return {
        linkedin: {
          credentials: {
            accessToken: secret.accessToken,
            memberId: metadata.userId,
          },
        },
      };
    }
    case "pinterest": {
      return {
        pinterest: {
          boardId: (metadata.settings?.boardId as string) ?? "",
          credentials: {
            accessToken: secret.accessToken,
          },
        },
      };
    }
    case "telegram": {
      return {
        telegram: {
          chatId: metadata.userId,
          credentials: {
            botToken: secret.accessToken,
          },
        },
      };
    }
    case "discord": {
      return { discord: { credentials: { botToken: secret.accessToken, channelId: metadata.userId } } };
    }
    case "github": {
      return {
        github: {
          credentials: {
            accessToken: secret.accessToken,
            repository: String(metadata.settings?.repository ?? ""),
            category: String(metadata.settings?.category ?? ""),
            repositoryId:
              typeof metadata.settings?.repositoryId === "string" ? metadata.settings.repositoryId : undefined,
            categoryId: typeof metadata.settings?.categoryId === "string" ? metadata.settings.categoryId : undefined,
            actorId: typeof metadata.settings?.actorId === "string" ? metadata.settings.actorId : undefined,
          },
        },
      };
    }
    case "farcaster": {
      return {
        farcaster: {
          credentials: {
            accessToken: secret.accessToken,
            instanceUrl: String(metadata.settings?.instanceUrl ?? ""),
            fid: String(metadata.settings?.fid ?? ""),
          },
        },
      };
    }
    case "nostr": {
      const relays = metadata.settings?.relays;
      if (!Array.isArray(relays) || !relays.every((relay) => typeof relay === "string"))
        throw new Error("Reconnect this Nostr account and choose its relays.");
      return { nostr: { credentials: { accessToken: secret.accessToken, relays, publicKey: metadata.userId } } };
    }
    case "matrix": {
      return {
        matrix: {
          credentials: {
            accessToken: secret.accessToken,
            instanceUrl: String(metadata.settings?.instanceUrl ?? ""),
            roomId: String(metadata.settings?.roomId ?? ""),
            userId: typeof metadata.settings?.userId === "string" ? metadata.settings.userId : undefined,
          },
        },
      };
    }
    case "lemmy": {
      const settings = metadata.settings;
      return {
        lemmy: {
          credentials: {
            accessToken: secret.accessToken,
            instanceUrl: String(settings?.instanceUrl ?? ""),
            community: String(settings?.community ?? ""),
            communityId: Number(settings?.communityId),
            personId: Number(settings?.personId),
            apiVersion: settings?.apiVersion === "v4" ? "v4" : "v3",
          },
        },
      };
    }
    case "hive": {
      return { hive: { credentials: { postingKey: secret.accessToken, username: metadata.userId } } };
    }
    case "discourse": {
      return {
        discourse: {
          credentials: {
            apiKey: secret.accessToken,
            instanceUrl: String(metadata.settings?.instanceUrl ?? ""),
            username: metadata.username ?? "",
            categoryId: Number(metadata.settings?.categoryId),
          },
        },
      };
    }
    case "wordpress": {
      return { wordpress: { credentials: { siteId: metadata.userId, accessToken: secret.accessToken } } };
    }
    case "mastodon": {
      return {
        mastodon: {
          credentials: {
            instanceUrl: String(metadata.settings?.instanceUrl ?? ""),
            accessToken: secret.accessToken,
          },
        },
      };
    }
    case "misskey": {
      return {
        misskey: {
          credentials: {
            instanceUrl: String(metadata.settings?.instanceUrl ?? ""),
            accessToken: secret.accessToken,
          },
        },
      };
    }
    case "peertube": {
      const { instanceUrl, channelId, channelName, accountId } = secret.tokenMetadata ?? {};
      if (
        typeof instanceUrl !== "string" ||
        typeof channelId !== "number" ||
        typeof accountId !== "number" ||
        typeof channelName !== "string" ||
        metadata.userId !== `${instanceUrl}#${channelId}`
      )
        throw new Error("Reconnect this PeerTube channel.");
      return {
        peertube: { credentials: { instanceUrl, channelId, accountId, channelName, accessToken: secret.accessToken } },
      };
    }
    case "steem": {
      if (!metadata.userId || metadata.username !== metadata.userId) throw new Error("Reconnect this Steem account.");
      return { steem: { credentials: { username: metadata.userId, postingKey: secret.accessToken } } };
    }
    case "vimeo": {
      return { vimeo: { credentials: { accessToken: secret.accessToken } } };
    }
    case "forem": {
      return {
        forem: {
          credentials: {
            instanceUrl: String(metadata.settings?.instanceUrl ?? "https://dev.to"),
            apiKey: secret.accessToken,
          },
        },
      };
    }
  }

  throw new Error(`Stored account resolution is not implemented for ${platform}.`);
}

export function parseAccountSelections(rawValues?: string[]): AccountSelections {
  const selections: AccountSelections = {};
  for (const raw of rawValues ?? []) {
    const [platformPart, ...aliasParts] = raw.split(":");
    const alias = aliasParts.join(":").trim();
    if (!platformPart || !alias) {
      throw new Error(`Invalid --account value "${raw}". Expected <platform>:<alias>.`);
    }

    const normalizedPlatform = platformPart.trim();
    assertCliPlatformSupported(normalizedPlatform);
    if (!isAccountPlatform(normalizedPlatform)) {
      throw new Error(`Stored accounts are not supported for platform "${normalizedPlatform}".`);
    }

    const platform = normalizedPlatform as Platform;
    const aliases = selections[platform] ?? [];
    if (aliases.includes(alias)) {
      throw new Error(`Duplicate --account selection "${raw}".`);
    }

    selections[platform] = [...aliases, alias];
  }

  return selections;
}

export class CredentialResolver {
  public constructor(
    private readonly cliConfig: CliConfigV1,
    private readonly secretStore: SecretStore,
  ) {}

  public async resolveAccount(platform: Platform, alias: string): Promise<ResolvedStoredAccount> {
    assertCliPlatformSupported(platform);
    if (!isAccountPlatform(platform)) {
      throw new Error(`Stored account resolution is not implemented for ${platform}.`);
    }

    const account = this.cliConfig[platform].accounts.find((candidate) => candidate.alias === alias);
    if (!account) {
      throw new Error(
        `No stored ${getAccountPlatformConfig(platform).displayName} account named "${alias}" was found. Run "simplepost account ${platform}" to inspect accounts.`,
      );
    }

    let accountSecret = parseOAuthAccountSecret(await this.secretStore.read(account.secretRef), platform);
    if (platform === "peertube" && (accountSecret.expiresAt ?? 0) <= Date.now() / 1000 + 300) {
      // Keep rotation and persistence in one lock. A second CLI process may
      // have refreshed this one-time token since we read the saved account.
      const payload = await this.secretStore.update(account.secretRef, async (current) => {
        const latest = parseOAuthAccountSecret(current, "peertube");
        if ((latest.expiresAt ?? 0) > Date.now() / 1000 + 300) return;
        if (!latest.refreshToken || !latest.tokenMetadata || (latest.refreshTokenExpiresAt ?? 0) <= Date.now() / 1000)
          throw new Error("Reconnect this PeerTube channel.");
        const { instanceUrl, channelId } = latest.tokenMetadata;
        if (
          typeof instanceUrl !== "string" ||
          typeof channelId !== "number" ||
          account.userId !== `${instanceUrl}#${channelId}`
        )
          throw new Error("Reconnect this PeerTube channel.");
        const tokens = await refreshPeerTube(latest.tokenMetadata, latest.refreshToken);
        return peerTubeSecret(tokens, latest.tokenMetadata);
      });
      accountSecret = parseOAuthAccountSecret(payload, "peertube");
    }
    if (platform === "tiktok" && needsTikTokRefresh(accountSecret)) {
      try {
        accountSecret = await this.refreshStoredTikTokAccount(account);
      } catch (error) {
        const message = error instanceof Error ? error.message : "TikTok credentials could not be refreshed.";
        throw new PostError(PostErrorType.CREDENTIALS_ERROR, message);
      }
    }
    return {
      alias: account.alias,
      metadata: account,
      platform,
      postOptions: buildStoredAccountPostOptions(platform, account, accountSecret),
      secretRef: account.secretRef,
    };
  }

  private async refreshStoredTikTokAccount(
    account: ResolvedStoredAccount["metadata"],
  ): Promise<OAuthAccountSecretPayload> {
    const reconnectMessage = `Reconnect TikTok with "simplepost account add tiktok --alias ${account.alias}".`;
    const payload = await this.secretStore.update(account.secretRef, async (current) => {
      const latest = parseOAuthAccountSecret(current, "tiktok");
      if (!needsTikTokRefresh(latest)) return;
      if (!latest.refreshToken || (latest.refreshTokenExpiresAt ?? Infinity) <= Date.now() / 1000) {
        throw new Error(`Saved TikTok credentials have expired. ${reconnectMessage}`);
      }
      const secretEnv = getClientSecretEnvVar("tiktok");
      const clientSecret = process.env[secretEnv];
      if (!clientSecret) {
        throw new Error(`Set ${secretEnv} for your TikTok app to refresh this account. ${reconnectMessage}`);
      }
      const refreshed = await refreshTikTokCredentials(
        latest.refreshToken,
        getStoredClientId("tiktok", latest),
        clientSecret,
      );

      // A rejected or unusable refresh token must not be submitted again.
      return refreshed ? { ...current, ...refreshed } : { ...current, refreshToken: undefined };
    });
    const secret = parseOAuthAccountSecret(payload, "tiktok");
    if (!secret.refreshToken) {
      throw new Error(`TikTok credentials could not be refreshed. ${reconnectMessage}`);
    }
    return secret;
  }

  public injectResolvedAccount(post: Post, account: ResolvedStoredAccount): Post {
    if (!post.platforms.includes(account.platform)) {
      throw new Error(
        `Received --account ${account.platform}:${account.alias}, but the post does not target platform "${account.platform}".`,
      );
    }

    const options: PostOptions = {
      ...(post.options ? structuredClone(post.options) : {}),
    };

    const nextPlatformOptions = account.postOptions[account.platform];
    if (nextPlatformOptions) {
      const existingPlatformOptions = options[account.platform] ?? {};
      (options as Record<string, unknown>)[account.platform] = {
        ...nextPlatformOptions,
        ...existingPlatformOptions,
        ...("credentials" in nextPlatformOptions ? { credentials: nextPlatformOptions.credentials } : {}),
      };
    }

    return {
      ...post,
      ...(Object.keys(options).length > 0 ? { options } : {}),
    };
  }
}
