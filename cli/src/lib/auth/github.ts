import crypto from "node:crypto";

import { verifyGitHubConnection } from "@simple-post/sdk";

import { resolveStoredAccountAlias } from "./oauth.js";

import { getAccountPlatformConfig } from "../account/platforms.js";

import type { AuthProvider, AuthProviderContext } from "./provider.js";
import type { CliConfigV1, OAuthAccountSecretPayload } from "../types.js";
interface GitHubLoginFlags {
  alias?: string;
  repository?: string;
  category?: string;
}
export class GitHubAuthProvider implements AuthProvider<GitHubLoginFlags> {
  public readonly platform = "github" as const;
  public async login(flags: GitHubLoginFlags, context: AuthProviderContext): Promise<CliConfigV1> {
    const ask = async (label: string) =>
      context.prompt.interactive ? (await context.prompt.text(label, { required: true })).trim() : "";
    const repository =
      flags.repository?.trim() ||
      process.env.GITHUB_DISCUSSIONS_REPOSITORY?.trim() ||
      (await ask("GitHub owner/repository"));
    const category =
      flags.category?.trim() || process.env.GITHUB_DISCUSSIONS_CATEGORY?.trim() || (await ask("Category slug"));
    const accessToken =
      process.env.GITHUB_DISCUSSIONS_ACCESS_TOKEN?.trim() ||
      (context.prompt.interactive ? await context.prompt.secret("GitHub Discussions access token") : "");
    const credentials = { accessToken, repository, category };
    const user = await verifyGitHubConnection(credentials);
    const id = user.id;
    const alias = await resolveStoredAccountAlias(
      context.prompt,
      context.config.github.accounts,
      this.platform,
      id,
      user.username,
      flags.alias,
    );
    const existing = context.config.github.accounts.find((account) => account.userId === id);
    const now = new Date().toISOString();
    const secretRef = existing?.secretRef ?? `github-account-${crypto.randomUUID()}`;
    const accounts = context.config.github.accounts.filter((account) => account.userId !== id);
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
    return { ...context.config, github: { accounts } };
  }
}
