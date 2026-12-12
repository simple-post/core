import { randomUUID } from "node:crypto";
import { openAsBlob } from "node:fs";
import path from "node:path";

import {
  ImageFitSchema,
  canFitImageIssue,
  fitPostImages,
  validatePostMedia,
  PostError,
  PostErrorType,
  post as publishPost,
  prepareMedia,
} from "@simple-post/sdk";
import { normalizeContentType } from "@simple-post/sdk/media-types";

import { collectPostInput } from "./input.js";

import { assertCliPlatformSupported, getAccountPlatformValues } from "../account/platforms.js";
import { remoteAccountsToAppRecords } from "../account/store.js";
import { loadCliConfig, getCliPaths } from "../config.js";
import { CredentialResolver } from "../credentials.js";
import {
  getSchedulerContextFromConfig,
  fetchSchedulerApi,
  fetchRemoteAccounts,
  type SchedulerContext,
  type RemotePostResponse,
} from "../scheduler/client.js";
import { createSecretStore } from "../secrets.js";
import { stdoutColors } from "../ux/colors.js";

import type { SecretStore } from "../secrets.js";
import type { PostFlagValues } from "./input.js";
import type { PromptSession } from "../ux/prompt.js";
import type { Config } from "@oclif/core";
import type { Platform, Post, PostResult } from "@simple-post/sdk";

interface ExecutionTarget {
  accountAlias?: string;
  platform: Platform;
  post: Post;
  secretRef?: string;
}

interface ExecutionOutcome {
  accountAlias?: string;
  platform: Platform;
  result: PostResult;
}

const PLATFORM_LABELS: Record<Platform, string> = {
  x: "X",
  youtube: "YouTube",
  telegram: "Telegram",
  facebook: "Facebook",
  instagram: "Instagram",
  tiktok: "TikTok",
  bluesky: "Bluesky",
  threads: "Threads",
  linkedin: "LinkedIn",
  pinterest: "Pinterest",
  discord: "Discord",
  github: "GitHub Discussions",
  farcaster: "Farcaster",
  matrix: "Matrix",
  nostr: "Nostr",
  discourse: "Discourse",
  hive: "Hive",
  lemmy: "Lemmy",
  mastodon: "Mastodon",
  misskey: "Misskey",
  peertube: "PeerTube",
  steem: "Steem",
  vimeo: "Vimeo",
  forem: "DEV/Forem",
  wordpress: "WordPress.com",
};

function hasExplicitCredentials(post: Post, platform: Platform): boolean {
  const platformOptions = post.options?.[platform];
  return Boolean(platformOptions && "credentials" in platformOptions && platformOptions.credentials);
}

function getPlatformLabel(platform: Platform): string {
  return PLATFORM_LABELS[platform];
}

function getUniquePlatforms(platforms: Platform[]): Platform[] {
  const seen = new Set<Platform>();
  return platforms.filter((platform) => {
    if (seen.has(platform)) {
      return false;
    }

    seen.add(platform);
    return true;
  });
}

function clonePostForPlatform(post: Post, platform: Platform): Post {
  return {
    ...post,
    platforms: [platform],
  };
}

function formatTargetLabel(target: { accountAlias?: string; platform: Platform }): string {
  return target.accountAlias
    ? `${getPlatformLabel(target.platform)} · ${target.accountAlias}`
    : getPlatformLabel(target.platform);
}

function formatPostSummary(results: ExecutionOutcome[]): string {
  const c = stdoutColors;
  const successes = results.filter((entry) => entry.result.error === PostErrorType.NO_ERROR);
  const failures = results.filter((entry) => entry.result.error !== PostErrorType.NO_ERROR);
  const lines = [c.bold("Post summary"), ""];

  if (successes.length > 0) {
    lines.push(c.lime(`Succeeded (${successes.length})`));
    for (const entry of successes) {
      const idPart = entry.result.id ? ` (id: ${entry.result.id})` : "";
      lines.push(
        `  ${c.lime("✓")} ${formatTargetLabel(entry)}: ${entry.result.message || "posted successfully"}${idPart}`,
      );
    }
  }

  if (failures.length > 0) {
    if (successes.length > 0) {
      lines.push("");
    }

    lines.push(c.red(`Failed (${failures.length})`));
    for (const entry of failures) {
      const message = entry.result.message ? ` - ${entry.result.message}` : "";
      lines.push(`  ${c.red("✗")} ${formatTargetLabel(entry)}: ${entry.result.error}${message}`);
    }
  }

  if (failures.length === 0) {
    lines.push(c.lime("All selected targets completed successfully."));
  }

  return lines.join("\n");
}

async function persistRefreshedStoredCredentials(
  store: SecretStore,
  secretRef: string,
  result: PostResult,
): Promise<void> {
  const refreshed = result.extraData?.refreshedCredentials;
  if (!refreshed) return;

  const existing = await store.read(secretRef);
  if (!existing || typeof existing !== "object" || Array.isArray(existing)) return;

  await store.write(secretRef, {
    ...existing,
    ...(refreshed.accessToken ? { accessToken: refreshed.accessToken } : {}),
    ...(refreshed.refreshToken ? { refreshToken: refreshed.refreshToken } : {}),
    ...(typeof refreshed.expiresAt === "number" ? { expiresAt: refreshed.expiresAt } : {}),
  });
}

async function buildExecutionTargets(options: {
  cliConfig: Awaited<ReturnType<typeof loadCliConfig>>;
  paths: ReturnType<typeof getCliPaths>;
  post: Post;
  prompt: PromptSession;
  selections: Awaited<ReturnType<typeof collectPostInput>>["accountSelections"];
}): Promise<{ store?: SecretStore; targets: Array<ExecutionTarget | ExecutionOutcome> }> {
  const hasStoredSelections = Object.values(options.selections).some((aliases) => (aliases?.length ?? 0) > 0);
  let store: SecretStore | undefined;
  let resolver: CredentialResolver | undefined;

  if (hasStoredSelections) {
    if (!options.cliConfig.storage) {
      throw new Error('Stored accounts are not configured yet. Run "simplepost setup" first.');
    }

    store = createSecretStore(options.paths, options.cliConfig.storage, options.prompt);
    resolver = new CredentialResolver(options.cliConfig, store);
  }

  for (const platform of Object.keys(options.selections) as Platform[]) {
    if ((options.selections[platform]?.length ?? 0) > 0 && !options.post.platforms.includes(platform)) {
      throw new Error(
        `Received --account for ${getPlatformLabel(platform)}, but the post does not target that platform.`,
      );
    }
  }

  const targets: Array<ExecutionTarget | ExecutionOutcome> = [];
  for (const platform of getUniquePlatforms(options.post.platforms)) {
    const aliases = options.selections[platform] ?? [];

    if (aliases.length === 0) {
      if (!hasExplicitCredentials(options.post, platform)) {
        throw new Error(
          `No account was selected for ${getPlatformLabel(platform)}. Use --account ${platform}:<alias> or provide credentials in the post options.`,
        );
      }

      targets.push({
        platform,
        post: clonePostForPlatform(options.post, platform),
      });
      continue;
    }

    if (!resolver) {
      throw new Error(
        `A stored ${getPlatformLabel(platform)} account was selected, but the credential resolver is unavailable.`,
      );
    }

    for (const alias of aliases) {
      try {
        const resolved = await resolver.resolveAccount(platform, alias);
        targets.push({
          accountAlias: alias,
          platform,
          post: clonePostForPlatform(resolver.injectResolvedAccount(options.post, resolved), platform),
          secretRef: resolved.secretRef,
        });
      } catch (error) {
        if (!(error instanceof PostError)) throw error;
        targets.push({ accountAlias: alias, platform, result: { error: error.errorType, message: error.message } });
      }
    }
  }

  return { store, targets };
}

async function postViaScheduler(
  ctx: SchedulerContext,
  post: Post,
  appAccountIds: string[],
  accounts: Array<{ appAccountId?: string; platform: Platform }>,
): Promise<ExecutionOutcome[]> {
  const uploadLocal = async (filePath: string) => {
    const form = new FormData();
    form.append(
      "file",
      await openAsBlob(filePath, { type: normalizeContentType("", filePath) ?? "application/octet-stream" }),
      path.basename(filePath),
    );
    return fetchSchedulerApi<{ url: string; filename: string; size: number }>(ctx, "/api/v1/upload", {
      method: "POST",
      body: form,
    });
  };
  const body: Record<string, unknown> = {
    message: post.content.text ?? "",
    accountIds: appAccountIds,
    idempotencyKey: randomUUID(),
    postingMode: "now",
  };

  const accountOptions: Record<string, Record<string, unknown>> = {};
  for (const accountId of appAccountIds) {
    const account = accounts.find((candidate) => candidate.appAccountId === accountId);
    if (!account) throw new Error(`Unknown SimplePost app account: ${accountId}`);
    const settings = post.options?.[account.platform];
    if (settings) {
      // Credentials are owned by the scheduler; never transmit SDK credentials.
      const { credentials: _credentials, ...publicOptions } = settings;
      const forwarded: Record<string, unknown> = { ...publicOptions };
      if (typeof forwarded.thumbnailPath === "string") {
        forwarded.thumbnailUrl = (await uploadLocal(forwarded.thumbnailPath)).url;
        delete forwarded.thumbnailPath;
      }
      accountOptions[accountId] = forwarded;
    }
  }
  if (Object.keys(accountOptions).length > 0) body.accountOptions = accountOptions;
  if (post.content.media?.length) {
    const media = [];
    for (const item of post.content.media) {
      const thumbnailUrl =
        item.type === "video" && item.thumbnailPath
          ? (await uploadLocal(item.thumbnailPath)).url
          : item.type === "video"
            ? item.thumbnailUrl
            : undefined;
      if (item.url) {
        media.push({
          id: randomUUID(),
          url: item.url,
          type: item.type,
          filename: new URL(item.url).pathname.split("/").pop() || item.type,
          size: item.size ?? 0,
          ...(item.type === "video" ? { thumbnailUrl, durationSec: item.durationSec } : {}),
        });
      } else if (item.path) {
        const uploaded = await uploadLocal(item.path);
        media.push({
          id: randomUUID(),
          ...uploaded,
          type: item.type,
          ...(item.type === "video" ? { thumbnailUrl, durationSec: item.durationSec } : {}),
        });
      }
    }
    body.media = media;
  }

  const response = await fetchSchedulerApi<RemotePostResponse>(ctx, "/api/v1/posts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!response.postingResults) {
    return [];
  }

  return response.postingResults.map((result) => ({
    accountAlias: result.accountId,
    platform: result.platform as Platform,
    result: {
      error: result.success ? PostErrorType.NO_ERROR : PostErrorType.OTHER,
      id: result.postId,
      message: result.message || (result.success ? undefined : result.error || "Unknown error"),
      url: result.postUrl,
    },
  }));
}

export async function runPostWorkflow(options: {
  config: Config;
  flags: PostFlagValues;
  prompt: PromptSession;
  writeOutput: (message: string) => void;
}): Promise<void> {
  if (options.flags.interactive) {
    options.prompt.printBanner();
  }

  const paths = getCliPaths(options.config.configDir);
  const cliConfig = await loadCliConfig(paths);

  // Build the account list: local + app accounts
  interface AccountEntry {
    alias: string;
    appAccountId?: string;
    displayName?: string;
    platform: typeof getAccountPlatformValues extends () => (infer T)[] ? T : never;
    source: "local" | "app";
    userId?: string;
    username?: string;
  }

  const localAccounts: AccountEntry[] = getAccountPlatformValues()
    .filter((platform) => platform !== "youtube")
    .flatMap((platform) =>
      cliConfig[platform].accounts.map((account) => ({
        alias: account.alias,
        displayName: account.displayName,
        platform,
        source: "local" as const,
        userId: account.userId,
        username: account.username,
      })),
    );

  const wantsAppAccounts = (options.flags["app-account-id"]?.length ?? 0) > 0;
  let schedulerCtx: SchedulerContext | undefined;
  let appAccounts: AccountEntry[] = [];

  if (cliConfig.scheduler) {
    try {
      schedulerCtx = await getSchedulerContextFromConfig(cliConfig, paths, options.prompt);
      const remoteAccounts = await fetchRemoteAccounts(schedulerCtx);
      for (const account of remoteAccounts) {
        if (options.flags["app-account-id"]?.includes(account.id)) assertCliPlatformSupported(account.platform);
      }
      appAccounts = remoteAccountsToAppRecords(remoteAccounts).map((record) => ({
        alias: record.displayName || record.username || record.appAccountId,
        appAccountId: record.appAccountId,
        displayName: record.displayName ?? undefined,
        platform: record.platform,
        source: "app" as const,
        username: record.username ?? undefined,
      }));
    } catch (error) {
      // App accounts are optional extras unless they were explicitly targeted.
      if (wantsAppAccounts) {
        throw error;
      }
    }
  } else if (wantsAppAccounts) {
    throw new Error('Using --app-account-id requires a SimplePost connection. Run "simplepost connect" first.');
  }

  const allAccounts = [...localAccounts, ...appAccounts];

  const postInput = await collectPostInput(options.flags, options.prompt, {
    accounts: allAccounts,
  });

  for (const platform of postInput.post.platforms) assertCliPlatformSupported(platform);
  const hasLocalSelections = Object.values(postInput.accountSelections).some((aliases) => (aliases?.length ?? 0) > 0);
  const hasAppSelections = postInput.appAccountIds.length > 0;

  if (!hasLocalSelections && !hasAppSelections) {
    throw new Error("No posting targets were selected.");
  }

  let fitMode = options.flags["fit-images"]
    ? ImageFitSchema.parse(options.flags["fit-images"])
    : postInput.post.imageFit;
  const hasImages = postInput.post.content.media?.some(
    (item) => item.type === "image" || item.thumbnailPath || item.thumbnailUrl,
  );
  if (!fitMode && hasImages) {
    const issues = (await validatePostMedia(postInput.post)).filter(
      (issue) => issue.severity === "error" && canFitImageIssue(issue),
    );
    if (issues.length > 0) {
      options.writeOutput(issues.map((issue) => `${issue.platform}: ${issue.message}`).join("\n"));
      if (options.prompt.interactive) {
        const choice = await options.prompt.select(
          "Fit images before posting?",
          [
            { value: "blur", label: "Pad with blurred background (keep the full image)" },
            { value: "crop", label: "Crop to fit (trim edges)" },
            { value: "cancel", label: "Cancel and choose different images" },
          ],
          "blur",
        );
        if (choice === "cancel") throw new Error("Posting cancelled. Original images have not been changed.");
        fitMode = ImageFitSchema.parse(choice);
      } else {
        // Don't abort the whole post: platforms without an image problem still
        // publish, and the affected ones report their own per-platform failure.
        options.writeOutput(
          "These platforms will fail unless the images are fitted. Retry with --fit-images crop or --fit-images blur to fit them.",
        );
      }
    }
  }
  const fitted = fitMode ? await fitPostImages(postInput.post, fitMode) : undefined;
  if (fitted) postInput.post = fitted.post;
  try {
    const outcomes: ExecutionOutcome[] = [];

    // Handle local account posting
    if (hasLocalSelections) {
      const executionPlan = await buildExecutionTargets({
        cliConfig,
        paths,
        post: {
          ...postInput.post,
          platforms: postInput.post.platforms.filter(
            (platform) => (postInput.accountSelections[platform]?.length ?? 0) > 0,
          ),
        },
        prompt: options.prompt,
        selections: postInput.accountSelections,
      });

      for (const target of executionPlan.targets) {
        if ("result" in target) {
          outcomes.push(target);
          continue;
        }
        // Staging uploads local files so platforms that need public URLs can
        // fetch them, but the SDK only validates once publishing starts. Check
        // first, so a post that cannot publish reports why instead of failing
        // in storage, and touches no storage on the way.
        const invalid = (await validatePostMedia(target.post)).some((issue) => issue.severity === "error");
        const prepared = invalid ? undefined : await prepareMedia(target.post);
        let results: Map<Platform, PostResult>;
        try {
          results = await publishPost(prepared?.post ?? target.post);
        } finally {
          await prepared?.cleanup();
        }
        const result = results.get(target.platform);
        if (!result) {
          throw new Error(`The SDK did not return a result for ${getPlatformLabel(target.platform)}.`);
        }

        outcomes.push({
          accountAlias: target.accountAlias,
          platform: target.platform,
          result,
        });

        if (executionPlan.store && target.secretRef) {
          await persistRefreshedStoredCredentials(executionPlan.store, target.secretRef, result);
        }
      }
    }

    // Handle app account posting via scheduler
    if (hasAppSelections && schedulerCtx) {
      const appOutcomes = await postViaScheduler(schedulerCtx, postInput.post, postInput.appAccountIds, appAccounts);
      outcomes.push(...appOutcomes);
    }

    if (outcomes.length === 0) {
      throw new Error("No posting targets were selected.");
    }

    options.writeOutput(formatPostSummary(outcomes));

    if (outcomes.some((entry) => entry.result.error !== PostErrorType.NO_ERROR)) {
      const failedTargets = outcomes
        .filter((entry) => entry.result.error !== PostErrorType.NO_ERROR)
        .map(formatTargetLabel);
      throw new Error(`Posting failed for: ${failedTargets.join(", ")}.`);
    }
  } finally {
    await fitted?.cleanup();
  }
}
