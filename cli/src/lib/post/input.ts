import { access, readFile } from "node:fs/promises";

import { PlatformSchema, PostSchema } from "@simple-post/sdk";

import { assertCliPlatformSupported, type AccountPlatform } from "../account/platforms.js";
import { parseAccountSelections } from "../credentials.js";

import type { AccountSelections } from "../credentials.js";
import type { PromptSession } from "../ux/prompt.js";
import type { Platform, Post, PostOptions } from "@simple-post/sdk";

interface InteractiveAccount {
  alias: string;
  displayName?: string;
  platform: AccountPlatform;
  source: "local" | "app";
  userId?: string;
  username?: string;
  /** App account ID for scheduler accounts */
  appAccountId?: string;
}

interface InteractiveTargetOption {
  alias?: string;
  appAccountId?: string;
  description: string;
  group: string;
  label: string;
  platform: Platform;
  source: "local" | "app";
  type: "account";
  value: string;
}

export type PostFlagValues = {
  "fit-images"?: string;
  interactive?: boolean;
  account?: string[];
  "app-account-id"?: string[];
  text?: string;
  image?: string[];
  video?: string[];
  document?: string[];
  "media-json"?: string;
  "post-json"?: string;
  "options-json"?: string;
  "log-level"?: string;
  "strict-mode"?: boolean;
  "x-reply-to-id"?: string;
  "telegram-chat-id"?: string;
  "telegram-parse-mode"?: string;
  "youtube-tags"?: string;
  "youtube-category-id"?: string;
  "youtube-playlist-id"?: string;
  "youtube-made-for-kids"?: boolean;
  "youtube-publish-at"?: string;
  "youtube-privacy-status"?: string;
  "facebook-publish-at"?: string;
  "instagram-placement"?: string;
  "instagram-paid-partnership"?: boolean;
  "instagram-collaborators"?: string;
  "instagram-location-id"?: string;
  "instagram-user-tags"?: string;
  "instagram-share-to-feed"?: boolean;
  "instagram-cover-url"?: string;
  "instagram-thumb-offset"?: number;
  "instagram-audio-name"?: string;
  "instagram-trial"?: string;
  "instagram-ai-generated"?: boolean;
  "instagram-product-tags"?: string;
  "instagram-sponsor-ids"?: string;
  "instagram-poll"?: string;
  "instagram-comment-prompt"?: boolean;
  "tiktok-publish-mode"?: string;
  "tiktok-auto-add-music"?: boolean;
  "tiktok-title"?: string;
  "tiktok-description"?: string;
  "tiktok-photo-cover-index"?: number;
  "tiktok-privacy-level"?: string;
  "tiktok-visibility"?: string;
  "tiktok-allow-comment"?: boolean;
  "tiktok-allow-duet"?: boolean;
  "tiktok-allow-stitch"?: boolean;
  "linkedin-visibility"?: string;
  "pinterest-board-id"?: string;
  "pinterest-title"?: string;
  "pinterest-description"?: string;
  "pinterest-link"?: string;
  "pinterest-alt-text"?: string;
  "forem-title"?: string;
  "forem-tags"?: string;
  "forem-published"?: boolean;
  "forem-canonical-url"?: string;
};

function isUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

async function parseJsonInput(raw: string): Promise<unknown> {
  try {
    await access(raw);
    const contents = await readFile(raw, "utf8");
    return JSON.parse(contents);
  } catch {
    return JSON.parse(raw);
  }
}

function inferPlatformsFromAccountSelections(selections: AccountSelections): Platform[] {
  return PlatformSchema.options.filter((platform) => (selections[platform]?.length ?? 0) > 0);
}

function jsonFlag(value: string, flag: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    throw new TypeError(`${flag} must be JSON.`);
  }
}

function listFlag(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function instagramOptionsFromFlags(flags: PostFlagValues): PostOptions["instagram"] | undefined {
  const instagram: NonNullable<PostOptions["instagram"]> = {
    ...(flags["instagram-placement"] && flags["instagram-placement"] !== "post"
      ? { placement: flags["instagram-placement"] as NonNullable<PostOptions["instagram"]>["placement"] }
      : {}),
    ...(flags["instagram-paid-partnership"] === undefined
      ? {}
      : { paidPartnership: flags["instagram-paid-partnership"] }),
    ...(flags["instagram-collaborators"] ? { collaborators: listFlag(flags["instagram-collaborators"]) } : {}),
    ...(flags["instagram-location-id"] ? { locationId: flags["instagram-location-id"] } : {}),
    ...(flags["instagram-user-tags"]
      ? {
          userTags: jsonFlag(flags["instagram-user-tags"], "--instagram-user-tags") as NonNullable<
            PostOptions["instagram"]
          >["userTags"],
        }
      : {}),
    ...(flags["instagram-share-to-feed"] === undefined ? {} : { shareToFeed: flags["instagram-share-to-feed"] }),
    ...(flags["instagram-cover-url"] ? { coverUrl: flags["instagram-cover-url"] } : {}),
    ...(flags["instagram-thumb-offset"] === undefined ? {} : { thumbOffsetMs: flags["instagram-thumb-offset"] }),
    ...(flags["instagram-audio-name"] ? { audioName: flags["instagram-audio-name"] } : {}),
    ...(flags["instagram-trial"]
      ? { trialGraduation: flags["instagram-trial"] as NonNullable<PostOptions["instagram"]>["trialGraduation"] }
      : {}),
    ...(flags["instagram-ai-generated"] ? { aiGenerated: true } : {}),
    ...(flags["instagram-product-tags"]
      ? {
          productTags: jsonFlag(flags["instagram-product-tags"], "--instagram-product-tags") as NonNullable<
            PostOptions["instagram"]
          >["productTags"],
        }
      : {}),
    ...(flags["instagram-sponsor-ids"] ? { brandedContentSponsorIds: listFlag(flags["instagram-sponsor-ids"]) } : {}),
    ...(flags["instagram-poll"]
      ? { poll: jsonFlag(flags["instagram-poll"], "--instagram-poll") as NonNullable<PostOptions["instagram"]>["poll"] }
      : {}),
    ...(flags["instagram-comment-prompt"] ? { commentPrompt: true } : {}),
  };
  return Object.keys(instagram).length > 0 ? instagram : undefined;
}

function buildOptions(flags: PostFlagValues): PostOptions | undefined {
  const options: PostOptions = {};
  const strictMode = flags["strict-mode"];
  if (flags["log-level"] || strictMode !== undefined) {
    options.common = {
      ...(flags["log-level"] ? { logLevel: flags["log-level"] as NonNullable<PostOptions["common"]>["logLevel"] } : {}),
      ...(strictMode === undefined ? {} : { strictMode }),
    };
  }

  if (flags["x-reply-to-id"]) {
    options.x = { ...options.x, replyToId: flags["x-reply-to-id"] };
  }

  if (flags["telegram-chat-id"] || flags["telegram-parse-mode"]) {
    options.telegram = {
      chatId: flags["telegram-chat-id"] ?? "",
      ...(flags["telegram-parse-mode"]
        ? { parseMode: flags["telegram-parse-mode"] as NonNullable<PostOptions["telegram"]>["parseMode"] }
        : {}),
    };
  }

  if (
    flags["forem-title"] ||
    flags["forem-tags"] ||
    flags["forem-published"] !== undefined ||
    flags["forem-canonical-url"]
  )
    options.forem = {
      ...(flags["forem-title"] ? { title: flags["forem-title"] } : {}),
      ...(flags["forem-tags"]
        ? {
            tags: flags["forem-tags"]
              .split(",")
              .map((tag) => tag.trim())
              .filter(Boolean),
          }
        : {}),
      ...(flags["forem-published"] === undefined ? {} : { published: flags["forem-published"] }),
      ...(flags["forem-canonical-url"] ? { canonicalUrl: flags["forem-canonical-url"] } : {}),
    };

  if (flags["facebook-publish-at"]) {
    options.facebook = { publishAt: flags["facebook-publish-at"] };
  }

  const instagram = instagramOptionsFromFlags(flags);
  if (instagram) options.instagram = instagram;

  if (
    flags["tiktok-publish-mode"] ||
    flags["tiktok-auto-add-music"] !== undefined ||
    flags["tiktok-title"] !== undefined ||
    flags["tiktok-description"] !== undefined ||
    flags["tiktok-photo-cover-index"] !== undefined ||
    flags["tiktok-privacy-level"] ||
    flags["tiktok-visibility"] ||
    flags["tiktok-allow-comment"] !== undefined ||
    flags["tiktok-allow-duet"] !== undefined ||
    flags["tiktok-allow-stitch"] !== undefined
  ) {
    options.tiktok = {
      ...(flags["tiktok-auto-add-music"] === undefined ? {} : { autoAddMusic: flags["tiktok-auto-add-music"] }),
      ...(flags["tiktok-title"] === undefined ? {} : { title: flags["tiktok-title"] }),
      ...(flags["tiktok-description"] === undefined ? {} : { description: flags["tiktok-description"] }),
      ...(flags["tiktok-photo-cover-index"] === undefined
        ? {}
        : { photoCoverIndex: flags["tiktok-photo-cover-index"] }),
      ...(flags["tiktok-privacy-level"]
        ? { privacyLevel: flags["tiktok-privacy-level"] as NonNullable<PostOptions["tiktok"]>["privacyLevel"] }
        : {}),
      ...(flags["tiktok-publish-mode"]
        ? { publishMode: flags["tiktok-publish-mode"] as NonNullable<PostOptions["tiktok"]>["publishMode"] }
        : {}),
      ...(flags["tiktok-visibility"]
        ? { visibility: flags["tiktok-visibility"] as NonNullable<PostOptions["tiktok"]>["visibility"] }
        : {}),
      ...(flags["tiktok-allow-comment"] === undefined ? {} : { allowComment: flags["tiktok-allow-comment"] }),
      ...(flags["tiktok-allow-duet"] === undefined ? {} : { allowDuet: flags["tiktok-allow-duet"] }),
      ...(flags["tiktok-allow-stitch"] === undefined ? {} : { allowStitch: flags["tiktok-allow-stitch"] }),
    };
  }

  if (flags["linkedin-visibility"]) {
    options.linkedin = {
      visibility: flags["linkedin-visibility"] as NonNullable<PostOptions["linkedin"]>["visibility"],
    };
  }

  if (
    flags["pinterest-board-id"] ||
    flags["pinterest-title"] ||
    flags["pinterest-description"] ||
    flags["pinterest-link"] ||
    flags["pinterest-alt-text"]
  ) {
    options.pinterest = {
      boardId: flags["pinterest-board-id"] ?? "",
      ...(flags["pinterest-title"] ? { title: flags["pinterest-title"] } : {}),
      ...(flags["pinterest-description"] ? { description: flags["pinterest-description"] } : {}),
      ...(flags["pinterest-link"] ? { link: flags["pinterest-link"] } : {}),
      ...(flags["pinterest-alt-text"] ? { altText: flags["pinterest-alt-text"] } : {}),
    };
  }

  return Object.keys(options).length > 0 ? options : undefined;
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
  forem: "DEV/Forem",
};

function getPlatformLabel(platform: Platform): string {
  return PLATFORM_LABELS[platform];
}

function buildInteractiveTargetOptions(options: {
  accounts: InteractiveAccount[];
  selectedAccounts: AccountSelections;
}): { defaultValues: string[]; options: InteractiveTargetOption[] } {
  const targetOptions: InteractiveTargetOption[] = [];
  const hasLocal = options.accounts.some((a) => a.source === "local");
  const hasApp = options.accounts.some((a) => a.source === "app");
  const showGroups = hasLocal && hasApp;

  for (const account of options.accounts) {
    const handle = account.username ? `@${account.username}` : account.alias;
    const displayName = account.displayName ?? "";
    const description = displayName ? `${handle} · ${displayName}` : handle;

    if (account.source === "app" && account.appAccountId) {
      targetOptions.push({
        appAccountId: account.appAccountId,
        description,
        group: showGroups ? "App accounts" : "Connected accounts",
        label: `${getPlatformLabel(account.platform)} · ${account.displayName || account.username || account.alias}`,
        platform: account.platform,
        source: "app",
        type: "account",
        value: `app:${account.appAccountId}`,
      });
    } else {
      targetOptions.push({
        alias: account.alias,
        description,
        group: showGroups ? "Local accounts" : "Connected accounts",
        label: `${getPlatformLabel(account.platform)} · ${account.alias}`,
        platform: account.platform,
        source: "local",
        type: "account",
        value: `account:${account.platform}:${account.alias}`,
      });
    }
  }

  const defaultValues = new Set<string>();

  for (const option of targetOptions) {
    if (option.source === "local") {
      const aliases = options.selectedAccounts[option.platform] ?? [];
      if (option.alias && aliases.includes(option.alias)) {
        defaultValues.add(option.value);
      }
    }
  }

  return {
    defaultValues: [...defaultValues],
    options: targetOptions,
  };
}

function resolveInteractiveTargets(
  selectedValues: string[],
  targetOptions: InteractiveTargetOption[],
): { accountSelections: AccountSelections; appAccountIds: string[]; platforms: Platform[] } {
  const selectedOptions = selectedValues.map((value) => {
    const option = targetOptions.find((candidate) => candidate.value === value);
    if (!option) {
      throw new Error(`Unknown interactive target selection: ${value}`);
    }

    return option;
  });

  const platforms: Platform[] = [];
  const usedPlatforms = new Set<Platform>();
  const accountSelections: AccountSelections = {};
  const appAccountIds: string[] = [];

  for (const option of selectedOptions) {
    if (!usedPlatforms.has(option.platform)) {
      usedPlatforms.add(option.platform);
      platforms.push(option.platform);
    }

    if (option.source === "app" && option.appAccountId) {
      appAccountIds.push(option.appAccountId);
    } else if (option.alias) {
      accountSelections[option.platform] = [...(accountSelections[option.platform] ?? []), option.alias];
    }
  }

  return { accountSelections, appAccountIds, platforms };
}

function logInteractiveSection(prompt: PromptSession, title: string, description?: string): void {
  prompt.log("");
  prompt.log(title);
  if (description) {
    prompt.log(description);
  }
  prompt.log("");
}

function filterOptionsForPlatforms(options: PostOptions | undefined, platforms: Platform[]): PostOptions | undefined {
  if (!options) {
    return undefined;
  }

  const filtered: PostOptions = {};
  if (options.common) {
    filtered.common = structuredClone(options.common);
  }

  for (const platform of platforms) {
    const platformOptions = options[platform];
    if (platformOptions) {
      (filtered as Record<string, unknown>)[platform] = structuredClone(platformOptions);
    }
  }

  return Object.keys(filtered).length > 0 ? filtered : undefined;
}

function describeMedia(media: NonNullable<Post["content"]["media"]>): string {
  if (media.length === 0) {
    return "none";
  }

  const imageCount = media.filter((entry) => entry.type === "image").length;
  const videoCount = media.filter((entry) => entry.type === "video").length;
  const documentCount = media.filter((entry) => entry.type === "document").length;
  const parts: string[] = [];

  if (imageCount > 0) {
    parts.push(`${imageCount} image${imageCount === 1 ? "" : "s"}`);
  }

  if (videoCount > 0) {
    parts.push(`${videoCount} video${videoCount === 1 ? "" : "s"}`);
  }

  if (documentCount > 0) {
    parts.push(`${documentCount} document${documentCount === 1 ? "" : "s"}`);
  }

  return parts.join(", ");
}

function describePlatformSettings(options: PostOptions | undefined, platforms: Platform[]): string {
  if (!options) {
    return "none";
  }

  const parts: string[] = [];

  if (platforms.includes("x") && options.x?.replyToId) {
    parts.push("X reply target");
  }

  if (platforms.includes("telegram") && options.telegram?.chatId) {
    parts.push(`Telegram chat ${options.telegram.chatId}`);
  }

  if (platforms.includes("facebook") && options.facebook?.publishAt) {
    parts.push("Facebook schedule");
  }

  if (platforms.includes("instagram") && options.instagram && Object.keys(options.instagram).length > 0) {
    parts.push("Instagram settings");
  }

  if (platforms.includes("tiktok") && options.tiktok) {
    parts.push("TikTok settings");
  }

  if (platforms.includes("linkedin") && options.linkedin?.visibility) {
    parts.push("LinkedIn visibility");
  }

  if (platforms.includes("pinterest") && options.pinterest?.boardId) {
    parts.push(`Pinterest board ${options.pinterest.boardId}`);
  }

  return parts.length > 0 ? parts.join(", ") : "none";
}

async function collectInteractiveMedia(
  prompt: PromptSession,
  existingMedia: NonNullable<Post["content"]["media"]>,
): Promise<NonNullable<Post["content"]["media"]>> {
  if (existingMedia.length > 0) {
    prompt.log("");
    prompt.log(`Current media: ${describeMedia(existingMedia)}`);
    prompt.log("");
    if (await prompt.confirm("Keep the current media selection?", true)) {
      return structuredClone(existingMedia);
    }
  }

  const media: NonNullable<Post["content"]["media"]> = [];
  while (await prompt.confirm(media.length === 0 ? "Add media?" : "Add another media item?", false)) {
    const typeInput = await prompt.select("Media type", [
      { label: "Image", value: "image" },
      { label: "Video", value: "video" },
      { label: "PDF Document (LinkedIn carousel)", value: "document" },
    ]);
    const source = (await prompt.text("Path or URL", { required: true })).trim();

    if (typeInput === "image") {
      const caption = (await prompt.text("Caption (optional)")).trim();
      media.push(
        isUrl(source)
          ? { type: "image", url: source, ...(caption ? { caption } : {}) }
          : { type: "image", path: source, ...(caption ? { caption } : {}) },
      );
      continue;
    }

    if (typeInput === "document") {
      const title = (await prompt.text("Document title (optional)")).trim();
      media.push(
        isUrl(source)
          ? { type: "document", url: source, ...(title ? { title } : {}) }
          : { type: "document", path: source, ...(title ? { title } : {}) },
      );
      continue;
    }

    const title = (await prompt.text("Video title (optional)")).trim();
    const description = (await prompt.text("Video description (optional)")).trim();
    media.push(
      isUrl(source)
        ? { type: "video", url: source, ...(title ? { title } : {}), ...(description ? { description } : {}) }
        : { type: "video", path: source, ...(title ? { title } : {}), ...(description ? { description } : {}) },
    );
  }

  return media;
}

interface SelectedAccountInfo {
  alias: string;
  platform: Platform;
  userId?: string;
}

async function collectInteractivePlatformOptions(
  prompt: PromptSession,
  platforms: Platform[],
  existingOptions?: PostOptions,
  selectedAccounts?: SelectedAccountInfo[],
  media: NonNullable<Post["content"]["media"]> = [],
): Promise<PostOptions | undefined> {
  const currentOptions = filterOptionsForPlatforms(existingOptions, platforms);
  const currentSummary = describePlatformSettings(currentOptions, platforms);

  if (currentOptions && currentSummary !== "none") {
    prompt.log("");
    prompt.log(`Current platform settings: ${currentSummary}`);
    prompt.log("");
    if (await prompt.confirm("Keep the current platform-specific settings?", true)) {
      return currentOptions;
    }
  }

  const options: PostOptions = currentOptions?.common ? { common: structuredClone(currentOptions.common) } : {};

  if (platforms.includes("x") && (await prompt.confirm("Add X-specific options?", false))) {
    logInteractiveSection(prompt, "X", "Only the settings relevant to this post are shown here.");
    const replyToId = (
      await prompt.text("Reply to post ID (optional)", {
        defaultValue: currentOptions?.x?.replyToId,
      })
    ).trim();
    if (replyToId) {
      options.x = {
        ...options.x,
        replyToId,
      };
    }
  }

  if (platforms.includes("telegram")) {
    const telegramAccounts = selectedAccounts?.filter((a) => a.platform === "telegram" && a.userId) ?? [];
    const storedChatIds = telegramAccounts.map((a) => ({ alias: a.alias, chatId: a.userId! }));

    if (storedChatIds.length > 0) {
      const chatLabel =
        storedChatIds.length === 1
          ? `${storedChatIds[0].alias} (${storedChatIds[0].chatId})`
          : storedChatIds.map((c) => `${c.alias} (${c.chatId})`).join(", ");
      logInteractiveSection(prompt, "Telegram", `Post to connected chat(s): ${chatLabel}`);
      const useStoredChat = await prompt.confirm("Use the connected chat(s) for this post?", true);
      if (!useStoredChat) {
        const chatId = (
          await prompt.text("Chat ID", {
            defaultValue: currentOptions?.telegram?.chatId,
            required: true,
          })
        ).trim();
        options.telegram = { chatId };
      }
    } else {
      logInteractiveSection(prompt, "Telegram", "Telegram needs a chat ID for every post.");
      const chatId = (
        await prompt.text("Chat ID", {
          defaultValue: currentOptions?.telegram?.chatId,
          required: true,
        })
      ).trim();
      options.telegram = { chatId };
    }

    let parseMode: NonNullable<PostOptions["telegram"]>["parseMode"] | undefined;
    if (await prompt.confirm("Set a parse mode?", false)) {
      parseMode = await prompt.select<Exclude<NonNullable<PostOptions["telegram"]>["parseMode"], undefined>>(
        "Parse mode",
        [
          { label: "HTML", value: "HTML" },
          { label: "Markdown", value: "Markdown" },
          { label: "MarkdownV2", value: "MarkdownV2" },
        ],
        currentOptions?.telegram?.parseMode,
      );
    }
    if (parseMode) {
      const base = options.telegram ?? {};
      const chatId =
        (base as { chatId?: string }).chatId ?? (storedChatIds.length === 1 ? storedChatIds[0]!.chatId : undefined);
      options.telegram = {
        ...base,
        parseMode,
        ...(chatId ? { chatId } : {}),
      } as NonNullable<PostOptions["telegram"]>;
    }
  }

  if (platforms.includes("instagram") && (await prompt.confirm("Add Instagram settings?", false))) {
    logInteractiveSection(prompt, "Instagram", "One photo or one video can also be published as a Story.");
    const placement = await prompt.select<"post" | "story" | "both">(
      "Placement",
      [
        { label: "Feed photo or Reel", value: "post" },
        { label: "Story only", value: "story" },
        { label: "Feed or Reel and Story", value: "both" },
      ],
      currentOptions?.instagram?.placement ?? "post",
    );
    const collaborators = (
      await prompt.text("Collaborators, comma-separated (optional, max 3)", {
        defaultValue: currentOptions?.instagram?.collaborators?.join(", "),
      })
    ).trim();
    const locationId = (
      await prompt.text("Location Page ID (optional)", { defaultValue: currentOptions?.instagram?.locationId })
    ).trim();
    const tagLine = (
      await prompt.text("Photo tag as username x y (optional)", {
        defaultValue: currentOptions?.instagram?.userTags?.[0]
          ? [
              currentOptions.instagram.userTags[0].username,
              currentOptions.instagram.userTags[0].x,
              currentOptions.instagram.userTags[0].y,
            ]
              .filter((part) => part !== undefined)
              .join(" ")
          : undefined,
      })
    ).trim();
    const [taggedName, tagX, tagY] = tagLine.split(/\s+/);
    options.instagram = {
      ...(placement === "post" ? {} : { placement }),
      ...(collaborators
        ? {
            collaborators: collaborators
              .split(",")
              .map((name) => name.trim())
              .filter(Boolean),
          }
        : {}),
      ...(locationId ? { locationId } : {}),
      ...(taggedName
        ? {
            userTags: [
              {
                username: taggedName,
                ...(tagX !== undefined && tagY !== undefined ? { x: Number(tagX), y: Number(tagY) } : {}),
              },
            ],
          }
        : {}),
    };
  }

  if (platforms.includes("facebook") && (await prompt.confirm("Schedule the Facebook post?", false))) {
    logInteractiveSection(prompt, "Facebook");
    const publishAt = (
      await prompt.text("Publish at timestamp (optional)", {
        defaultValue: currentOptions?.facebook?.publishAt,
      })
    ).trim();
    if (publishAt) {
      options.facebook = { publishAt };
    }
  }

  if (platforms.includes("tiktok") && (await prompt.confirm("Add TikTok-specific settings?", false))) {
    logInteractiveSection(prompt, "TikTok");
    const publishMode = await prompt.select<"public" | "draft">(
      "Publish mode",
      [
        { label: "Direct Post", value: "public" },
        { label: "Upload to TikTok inbox (add music and publish manually)", value: "draft" },
      ],
      currentOptions?.tiktok?.publishMode ?? "public",
    );
    options.tiktok = { publishMode };
    if (publishMode === "public") {
      options.tiktok.privacyLevel = await prompt.select<
        NonNullable<NonNullable<PostOptions["tiktok"]>["privacyLevel"]>
      >(
        "Privacy (choose an option available to your TikTok account)",
        [
          { label: "Everyone", value: "PUBLIC_TO_EVERYONE" },
          { label: "Friends", value: "MUTUAL_FOLLOW_FRIENDS" },
          { label: "Followers", value: "FOLLOWER_OF_CREATOR" },
          { label: "Only me", value: "SELF_ONLY" },
        ],
        currentOptions?.tiktok?.privacyLevel,
      );
    }
    if (media.length > 0 && media.every((item) => item.type === "image")) {
      const title = (
        await prompt.text("Photo title (optional, up to 90 characters)", {
          defaultValue: currentOptions?.tiktok?.title,
        })
      ).trim();
      if (title) options.tiktok.title = title;
      if (publishMode === "public")
        options.tiktok.autoAddMusic = await prompt.confirm(
          "Automatically add TikTok-recommended music?",
          currentOptions?.tiktok?.autoAddMusic ?? false,
        );
    }
  }

  if (platforms.includes("linkedin") && (await prompt.confirm("Add LinkedIn visibility settings?", false))) {
    logInteractiveSection(prompt, "LinkedIn");
    const visibility = await prompt.select(
      "Visibility",
      [
        { label: "PUBLIC", value: "PUBLIC" },
        { label: "CONNECTIONS", value: "CONNECTIONS" },
      ],
      currentOptions?.linkedin?.visibility,
    );
    options.linkedin = { visibility };
  }

  if (platforms.includes("pinterest")) {
    logInteractiveSection(prompt, "Pinterest", "Pinterest needs a board ID for every post.");
    const boardId = (
      await prompt.text("Board ID", {
        defaultValue: currentOptions?.pinterest?.boardId,
        required: true,
      })
    ).trim();
    let title = "";
    let description = "";
    let link = "";
    let altText = "";

    if (await prompt.confirm("Add Pinterest details?", false)) {
      title = (await prompt.text("Title (optional)", { defaultValue: currentOptions?.pinterest?.title })).trim();
      description = (
        await prompt.text("Description (optional)", {
          defaultValue: currentOptions?.pinterest?.description,
        })
      ).trim();
      link = (await prompt.text("Link URL (optional)", { defaultValue: currentOptions?.pinterest?.link })).trim();
      altText = (await prompt.text("Alt text (optional)", { defaultValue: currentOptions?.pinterest?.altText })).trim();
    }

    options.pinterest = {
      boardId,
      ...(title ? { title } : {}),
      ...(description ? { description } : {}),
      ...(link ? { link } : {}),
      ...(altText ? { altText } : {}),
    };
  }

  return Object.keys(options).length > 0 ? options : undefined;
}

async function askInteractivePost(
  prompt: PromptSession,
  availableAccounts: { accounts: InteractiveAccount[] },
  existingSelections: AccountSelections,
): Promise<{ accountSelections: AccountSelections; appAccountIds: string[]; post: Post }> {
  if (availableAccounts.accounts.length === 0) {
    throw new Error(
      'No connected accounts are available yet. Run "simplepost account add" or "simplepost connect" first.',
    );
  }

  const targetOptions = buildInteractiveTargetOptions({
    accounts: availableAccounts.accounts,
    selectedAccounts: existingSelections,
  });
  const selectedTargets = await prompt.multiSelect(
    "Which connected accounts should receive this post?",
    targetOptions.options,
    {
      defaultValues: targetOptions.defaultValues,
      minSelections: 1,
    },
  );
  const targetSelection = resolveInteractiveTargets(selectedTargets, targetOptions.options);

  // Local account metadata supplies stored chat IDs; posting options apply to all targets.
  const localPlatforms = targetSelection.platforms.filter(
    (platform) =>
      (targetSelection.accountSelections[platform]?.length ?? 0) > 0 || targetSelection.appAccountIds.length === 0,
  );
  const selectedAccountInfos: SelectedAccountInfo[] = localPlatforms.flatMap((platform) => {
    const aliases = targetSelection.accountSelections[platform] ?? [];
    return aliases.map((alias) => {
      const account = availableAccounts.accounts.find((a) => a.platform === platform && a.alias === alias);
      return { alias, platform, userId: account?.userId };
    });
  });
  const text = (await prompt.text("Post text (optional)")).trim();
  const media = await collectInteractiveMedia(prompt, []);

  const postPlatforms = targetSelection.platforms;
  const postOptions = await collectInteractivePlatformOptions(
    prompt,
    postPlatforms,
    undefined,
    selectedAccountInfos,
    media,
  );

  return {
    accountSelections: targetSelection.accountSelections,
    appAccountIds: targetSelection.appAccountIds,
    post: PostSchema.parse({
      platforms: postPlatforms,
      content: {
        ...(text ? { text } : {}),
        ...(media.length > 0 ? { media } : {}),
      },
      ...(postOptions ? { options: filterOptionsForPlatforms(postOptions, postPlatforms) } : {}),
    }),
  };
}

function resolveAppAccountSelection(
  requestedIds: string[],
  accounts: InteractiveAccount[],
): { appAccountIds: string[]; platforms: Platform[] } {
  const appAccountIds: string[] = [];
  const platforms: Platform[] = [];

  for (const raw of requestedIds) {
    const id = raw.trim();
    if (!id) {
      throw new Error("Invalid empty --app-account-id value.");
    }

    if (appAccountIds.includes(id)) {
      throw new Error(`Duplicate --app-account-id selection "${id}".`);
    }

    const account = accounts.find((candidate) => candidate.source === "app" && candidate.appAccountId === id);
    if (!account) {
      throw new Error(
        `No SimplePost app account with ID "${id}" was found. Run "simplepost account" to list the available IDs.`,
      );
    }

    appAccountIds.push(id);
    if (!platforms.includes(account.platform)) {
      platforms.push(account.platform);
    }
  }

  return { appAccountIds, platforms };
}

async function buildPostFromFlags(
  flags: PostFlagValues,
  accountSelections: AccountSelections,
  appPlatforms: Platform[] = [],
): Promise<Post> {
  if (flags["post-json"]) {
    return PostSchema.parse(await parseJsonInput(flags["post-json"]));
  }

  const platforms = [...new Set([...inferPlatformsFromAccountSelections(accountSelections), ...appPlatforms])];
  if (platforms.length === 0) {
    throw new Error(
      "Choose at least one target with --account or --app-account-id, or provide a full payload with --post-json.",
    );
  }

  const media: NonNullable<Post["content"]["media"]> = [];

  for (const image of flags.image ?? []) {
    media.push(isUrl(image) ? { type: "image", url: image } : { type: "image", path: image });
  }

  for (const video of flags.video ?? []) {
    media.push(isUrl(video) ? { type: "video", url: video } : { type: "video", path: video });
  }

  for (const document of flags.document ?? []) {
    media.push(isUrl(document) ? { type: "document", url: document } : { type: "document", path: document });
  }

  if (flags["media-json"]) {
    const parsedMedia = await parseJsonInput(flags["media-json"]);
    if (!Array.isArray(parsedMedia)) {
      throw new TypeError("--media-json must parse to an array.");
    }

    media.push(...(parsedMedia as NonNullable<Post["content"]["media"]>));
  }

  let options = buildOptions(flags);
  if (flags["options-json"]) {
    const parsedOptions = await parseJsonInput(flags["options-json"]);
    options = { ...options, ...(parsedOptions as PostOptions) };
  }

  return PostSchema.parse({
    platforms,
    content: {
      ...(flags.text ? { text: flags.text } : {}),
      ...(media.length > 0 ? { media } : {}),
    },
    ...(options ? { options } : {}),
  });
}

export async function collectPostInput(
  flags: PostFlagValues,
  prompt: PromptSession,
  options: { accounts: InteractiveAccount[] },
): Promise<{ accountSelections: AccountSelections; appAccountIds: string[]; post: Post }> {
  if (Object.entries(flags).some(([name, value]) => name.startsWith("youtube-") && value !== undefined))
    assertCliPlatformSupported("youtube");
  const existingSelections = parseAccountSelections(flags.account);
  if (flags.interactive) {
    const interactive = await askInteractivePost(prompt, options, existingSelections);
    return {
      accountSelections: interactive.accountSelections,
      appAccountIds: interactive.appAccountIds,
      post: interactive.post,
    };
  }

  const appSelection = resolveAppAccountSelection(flags["app-account-id"] ?? [], options.accounts);
  return {
    accountSelections: existingSelections,
    appAccountIds: appSelection.appAccountIds,
    post: await buildPostFromFlags(flags, existingSelections, appSelection.platforms),
  };
}
