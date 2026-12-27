import {
  getFirstCommentMaxLength,
  hasFirstCommentPermission,
  isFirstCommentCapablePlatform,
  mapPlatformName,
} from "@simple-post/sdk/platform-names";
import {
  copyDisplayMessage,
  describeDisplayMessage,
  getValidationRulesForPlatform,
  validateContentForPlatform,
} from "@simple-post/sdk/validation";

import { getPlatformById } from "@/components/visual/platforms";
import { isPreviewOnlyConnectedAccount } from "@/lib/accounts/account-state";
import { usesInstagramFacebookLogin } from "@/lib/accounts/instagram-facebook";
import type { AccountOptionsMap, AccountOverridesMap, ConnectedAccount, MediaFile } from "@/types";

import type {
  Content,
  FirstCommentSettings,
  Media,
  Platform,
  ThreadSegment,
  ValidationIssue,
  ValidationResult,
  PlatformValidationRules,
  PostOptions,
} from "@simple-post/sdk";

const THREAD_CAPABLE_PLATFORMS = new Set<Platform>(["x", "bluesky", "threads", "telegram"]);
const TIKTOK_PRIVACY_LEVELS = new Set([
  "PUBLIC_TO_EVERYONE",
  "MUTUAL_FOLLOW_FRIENDS",
  "FOLLOWER_OF_CREATOR",
  "SELF_ONLY",
]);

const buildContent = (message: string, mediaFiles: MediaFile[]): Content => {
  const media: Media[] = mediaFiles.map((file): Media => {
    if (file.type === "image") {
      return {
        type: "image",
        altText: file.altText,
        id: file.id,
        url: file.url,
        size: file.size,
        contentType: file.contentType,
      };
    }
    if (file.type === "document") {
      return {
        type: "document",
        url: file.url,
        size: file.size,
        contentType: file.contentType,
        title: file.title,
        filename: file.filename,
      };
    }
    return {
      type: "video",
      id: file.id,
      url: file.url,
      size: file.size,
      contentType: file.contentType,
      thumbnailUrl: file.thumbnailUrl,
      durationSec: file.durationSec,
    };
  });

  return {
    text: message ?? "",
    media: media.length > 0 ? media : undefined,
  };
};

function isThreadCapable(platform: Platform): boolean {
  return THREAD_CAPABLE_PLATFORMS.has(platform);
}

function getTikTokPrivacyLevel(options: Record<string, unknown>): string | undefined {
  const privacyLevel = options.privacyLevel;
  if (typeof privacyLevel === "string" && TIKTOK_PRIVACY_LEVELS.has(privacyLevel)) {
    return privacyLevel;
  }

  switch (options.visibility) {
    case "public": {
      return "PUBLIC_TO_EVERYONE";
    }
    case "friends": {
      return "MUTUAL_FOLLOW_FRIENDS";
    }
    case "private": {
      return "SELF_ONLY";
    }
    default: {
      return undefined;
    }
  }
}

export type ValidationAccount = Pick<
  ConnectedAccount,
  "id" | "platform" | "tokenMetadata" | "previewOnly" | "instagramViaFacebook"
> & {
  scope?: string | null;
};

function validateAccountOptions(account: ValidationAccount, accountOptions?: AccountOptionsMap): ValidationIssue[] {
  const platform = mapPlatformName(account.platform);
  const selected = accountOptions?.[account.id];
  const viaFacebook = account.instagramViaFacebook || usesInstagramFacebookLogin(account.tokenMetadata);
  const facebookLoginOptions =
    selected?.poll != null ||
    selected?.commentPrompt === true ||
    (Array.isArray(selected?.productTags) && selected.productTags.length > 0) ||
    (Array.isArray(selected?.brandedContentSponsorIds) && selected.brandedContentSponsorIds.length > 0);
  if ((selected?.paidPartnership === true || facebookLoginOptions) && (platform !== "instagram" || !viaFacebook)) {
    const paidOnly = selected?.paidPartnership === true && !facebookLoginOptions;
    return [
      describeDisplayMessage(
        {
          platform,
          severity: "error",
          code: paidOnly ? "instagram_paid_partnership_connection_required" : "instagram_facebook_login_required",
          field: paidOnly ? "accountOptions.paidPartnership" : "accountOptions",
          message: paidOnly
            ? "Paid Partnership publishing requires Instagram connected through a Facebook Page."
            : "Polls, comment prompts, product tags, and brand partner IDs require Instagram connected through a Facebook Page.",
          meta: { accountId: account.id },
        },
        paidOnly
          ? "Paid Partnership publishing requires Instagram connected through a Facebook Page."
          : "Polls, comment prompts, product tags, and brand partner IDs require Instagram connected through a Facebook Page.",
      ),
    ];
  }
  if (mapPlatformName(account.platform) === "youtube" && accountOptions?.[account.id]?.playlistId) {
    return [
      describeDisplayMessage(
        {
          platform: "youtube",
          severity: "error",
          code: "youtube_playlist_unavailable",
          message:
            "YouTube playlist assignment is temporarily unavailable. Remove the playlist option and add the video to a playlist in YouTube Studio after publishing.",
          field: "accountOptions.playlistId",
          meta: { accountId: account.id },
        },
        "YouTube playlist assignment is temporarily unavailable. Remove the playlist option and add the video to a playlist in YouTube Studio after publishing.",
      ),
    ];
  }
  if (mapPlatformName(account.platform) === "pinterest") {
    const boardId = accountOptions?.[account.id]?.boardId;
    return typeof boardId === "string" && boardId.trim()
      ? []
      : [
          describeDisplayMessage(
            {
              platform: "pinterest",
              severity: "error",
              code: "pinterest_board_required",
              message:
                'Select a Pinterest board before posting or scheduling this account. Set accountOptions["' +
                account.id +
                '"].boardId.',
              field: "accountOptions.boardId",
              meta: { accountId: account.id },
            },
            'Select a Pinterest board before posting or scheduling this account. Set accountOptions["{{accountId}}"].boardId.',
            { accountId: account.id },
          ),
        ];
  }
  if (mapPlatformName(account.platform) !== "tiktok") {
    return [];
  }

  const options = accountOptions?.[account.id] ?? {};
  if (options.publishMode === "draft") {
    return [];
  }

  const errors: ValidationIssue[] = [];
  const privacyLevel = getTikTokPrivacyLevel(options);

  if (!privacyLevel) {
    errors.push(
      describeDisplayMessage(
        {
          platform: "tiktok",
          severity: "error",
          code: "tiktok_privacy_status_required",
          message: `Select a TikTok privacy status before posting or scheduling this account. Set accountOptions["${account.id}"].privacyLevel to the user-selected value; MCP clients can call get_tiktok_creator_info for available choices.`,
          field: "accountOptions.privacyLevel",
          meta: { accountId: account.id },
        },
        'Select a TikTok privacy status before posting or scheduling this account. Set accountOptions["{{value1}}"].privacyLevel to the user-selected value; MCP clients can call get_tiktok_creator_info for available choices.',
        { value1: String(account.id) },
      ),
    );
  }

  if (
    options.commercialContentDisclosure === true &&
    options.discloseYourBrand !== true &&
    options.discloseBrandedContent !== true
  ) {
    errors.push(
      describeDisplayMessage(
        {
          platform: "tiktok",
          severity: "error",
          code: "tiktok_commercial_disclosure_required",
          message: "Indicate whether this content promotes your brand, a third-party brand, or both.",
          field: "accountOptions.commercialContentDisclosure",
          meta: { accountId: account.id },
        },
        "Indicate whether this content promotes your brand, a third-party brand, or both.",
      ),
    );
  }

  if (options.discloseBrandedContent === true && privacyLevel === "SELF_ONLY") {
    errors.push(
      describeDisplayMessage(
        {
          platform: "tiktok",
          severity: "error",
          code: "tiktok_branded_content_private",
          message: "Branded content visibility cannot be set to private.",
          field: "accountOptions.privacyLevel",
          meta: { accountId: account.id },
        },
        "Branded content visibility cannot be set to private.",
      ),
    );
  }

  return errors;
}

export interface PlatformValidationResponse {
  accountId: string;
  platform: Platform;
  rules: PlatformValidationRules;
  errors: ValidationResult["errors"];
  warnings: ValidationResult["warnings"];
  isValid: boolean;
  usesCommonContent: boolean;
}

export interface ValidationSummary {
  errors: ValidationResult["errors"];
  warnings: ValidationResult["warnings"];
  isValid: boolean;
}

export interface ValidationResultByPlatform<Account extends ValidationAccount = ConnectedAccount> {
  platforms: Platform[];
  results: PlatformValidationResponse[];
  summary: ValidationSummary;
  accounts: Account[];
}

export type ResolvedPostInput<Account extends ValidationAccount> = {
  message: string;
  media: MediaFile[];
  accounts: Account[];
  accountOptions?: AccountOptionsMap;
  accountOverrides?: AccountOverridesMap;
  thread?: ThreadSegment[];
  firstComment?: FirstCommentSettings;
  /** Disable filename hints after the server has inspected actual media bytes. */
  mediaFormatHints?: boolean;
  isPlatformEnabled?: (platform: string) => boolean;
};

export function validatePostContent<Account extends ValidationAccount>(
  params: ResolvedPostInput<Account>,
): ValidationResultByPlatform<Account> {
  const platforms = [...new Set(params.accounts.map((account) => mapPlatformName(account.platform)))] as Platform[];
  const overrides = params.accountOverrides || {};
  const sharedThread = params.thread ?? [];
  const anyThreadCapable = params.accounts.some((account) => isThreadCapable(mapPlatformName(account.platform)));

  const results: PlatformValidationResponse[] = params.accounts.map((account) => {
    const platform = mapPlatformName(account.platform);
    const override = overrides[account.id];
    const usesCommonContent = !override;
    const rootContent = buildContent(override?.message ?? params.message ?? "", override?.media ?? params.media ?? []);

    const accountThread = override?.thread ?? sharedThread;
    const threadAware = isThreadCapable(platform);
    const segments: Array<{ field: string; content: Content }> = [{ field: "text", content: rootContent }];

    if (threadAware) {
      accountThread.forEach((segment, index) => {
        segments.push({
          field: `thread[${index}]`,
          content: buildContent(segment.message ?? "", segment.media ?? []),
        });
      });
    }

    const errors: ValidationResult["errors"] = [];
    const warnings: ValidationResult["warnings"] = [];

    // Show format guidance as soon as the attachment/account is selected.
    // A filename is only a hint: the server checks real bytes before publishing
    // or scheduling, so a mislabeled JPEG is not blocked by client metadata.
    if (platform === "instagram" && params.mediaFormatHints !== false) {
      for (const [index, file] of (override?.media ?? params.media ?? []).entries()) {
        if (file.type === "image" && /\.png$/i.test(file.filename)) {
          warnings.push(
            describeDisplayMessage(
              {
                platform,
                severity: "warning",
                code: "instagram_png_format_hint",
                message:
                  "Instagram does not support PNG images. Convert this image to JPEG before posting or scheduling.",
                field: `text.media[${index}]`,
                meta: { accountId: account.id },
              },
              "Instagram does not support PNG images. Convert this image to JPEG before posting or scheduling.",
            ),
          );
        }
      }
    }

    errors.push(...validateAccountOptions(account, params.accountOptions));

    if (params.isPlatformEnabled && !params.isPlatformEnabled(account.platform)) {
      errors.push(
        describeDisplayMessage(
          {
            platform,
            severity: "error",
            code: "provider_disabled",
            message: `${getPlatformById(account.platform)?.name ?? account.platform} is not enabled in this environment.`,
            field: "accounts",
            meta: { accountId: account.id },
          },
          "{{value1}} is not enabled in this environment.",
          { value1: String(getPlatformById(account.platform)?.name ?? account.platform) },
        ),
      );
    }

    if (isPreviewOnlyConnectedAccount(account)) {
      errors.push(
        describeDisplayMessage(
          {
            platform,
            severity: "error",
            code: "preview_only_account",
            message: `${getPlatformById(platform)?.name ?? platform} is configured for preview only. Connect a real account before posting.`,
            field: "accounts",
            meta: { accountId: account.id },
          },
          "{{value1}} is configured for preview only. Connect a real account before posting.",
          { value1: String(getPlatformById(platform)?.name ?? platform) },
        ),
      );
    }

    for (const { field, content } of segments) {
      const validation = validateContentForPlatform(platform, content, {
        [platform]:
          platform === "x" && field !== "text"
            ? { ...params.accountOptions?.[account.id], taggedUserIds: undefined }
            : params.accountOptions?.[account.id],
      } as PostOptions);
      const withMeta = (issue: ValidationIssue) =>
        copyDisplayMessage(issue, {
          ...issue,
          field: issue.field === "text" ? field : `${field}.${issue.field}`,
          meta: { ...issue.meta, accountId: account.id },
        });
      validation.errors.forEach((issue) => errors.push(withMeta(issue)));
      validation.warnings.forEach((issue) => warnings.push(withMeta(issue)));
    }

    // Without any thread-capable account the post is blocked below, so nothing would be published here.
    if (!threadAware && anyThreadCapable && accountThread.length > 0) {
      warnings.push(
        describeDisplayMessage(
          {
            platform,
            severity: "warning",
            code: "thread_not_supported",
            message: `${getPlatformById(platform)?.name ?? platform} doesn't support threads, so only the first post will be published there.`,
            field: "thread",
            meta: { accountId: account.id },
          },
          "{{value1}} doesn't support threads, so only the first post will be published there.",
          { value1: String(getPlatformById(platform)?.name ?? platform) },
        ),
      );
    }

    if (params.firstComment?.enabled) {
      const commentText = params.firstComment.text.trim();
      const platformName = getPlatformById(platform)?.name ?? platform;
      const placement = params.accountOptions?.[account.id]?.placement;
      if (!isFirstCommentCapablePlatform(platform)) {
        warnings.push(
          describeDisplayMessage(
            {
              platform,
              severity: "warning",
              code: "first_comment_not_supported",
              message: `${platformName} doesn't support first comments through SimplePost, so the first comment will be skipped there.`,
              field: "firstComment",
              meta: { accountId: account.id },
            },
            "{{value1}} doesn't support first comments through SimplePost, so the first comment will be skipped there.",
            { value1: String(platformName) },
          ),
        );
      } else if (!hasFirstCommentPermission(platform, account.scope)) {
        warnings.push(
          describeDisplayMessage(
            {
              platform,
              severity: "warning",
              code: "first_comment_permission_required",
              message: `${platformName} requires comment permissions for first comments, so the first comment will be skipped for this account.`,
              field: "firstComment",
              meta: { accountId: account.id },
            },
            "{{value1}} requires comment permissions for first comments, so the first comment will be skipped for this account.",
            { value1: String(platformName) },
          ),
        );
      } else if ((platform === "facebook" || platform === "instagram") && placement === "story") {
        warnings.push(
          describeDisplayMessage(
            {
              platform,
              severity: "warning",
              code: "first_comment_story_unsupported",
              message: `Stories don't support comments, so the first comment will be skipped on ${platformName}.`,
              field: "firstComment",
              meta: { accountId: account.id },
            },
            "Stories don't support comments, so the first comment will be skipped on {{value1}}.",
            { value1: String(platformName) },
          ),
        );
      } else if (commentText.length > 0) {
        const maxLength = getFirstCommentMaxLength(platform);
        if (maxLength !== undefined && commentText.length > maxLength) {
          errors.push(
            describeDisplayMessage(
              {
                platform,
                severity: "error",
                code: "first_comment_too_long",
                message: `First comment exceeds ${platformName}'s ${maxLength.toLocaleString("en-US")}-character limit (${commentText.length.toLocaleString("en-US")} characters).`,
                field: "firstComment.text",
                limit: maxLength,
                actual: commentText.length,
                meta: { accountId: account.id },
              },
              "First comment exceeds {{value1}}'s {{limit, number}}-character limit ({{actual, number}} characters).",
              { value1: String(platformName), limit: maxLength, actual: commentText.length },
            ),
          );
        }
      }
    }

    return {
      accountId: account.id,
      platform,
      rules: getValidationRulesForPlatform(platform),
      errors,
      warnings,
      isValid: errors.length === 0,
      usesCommonContent,
    };
  });

  const anyThread = sharedThread.length > 0 || Object.values(overrides).some((o) => (o.thread ?? []).length > 0);
  const crossAccountErrors: ValidationResult["errors"] = [];
  if (anyThread && !anyThreadCapable) {
    crossAccountErrors.push(
      describeDisplayMessage(
        {
          platform: "common",
          severity: "error",
          code: "no_thread_capable_accounts",
          message:
            "None of the selected accounts support threads. Remove the extra posts or add an account that supports them (X, Bluesky, Threads, or Telegram).",
          field: "thread",
        },
        "None of the selected accounts support threads. Remove the extra posts or add an account that supports them (X, Bluesky, Threads, or Telegram).",
      ),
    );
  }

  if (params.firstComment?.enabled && params.firstComment.text.trim().length === 0) {
    crossAccountErrors.push(
      describeDisplayMessage(
        {
          platform: "common",
          severity: "error",
          code: "first_comment_empty",
          message: "Enter text for the first comment or turn off first comment.",
          field: "firstComment.text",
        },
        "Enter text for the first comment or turn off first comment.",
      ),
    );
  }

  const errors = [...results.flatMap((result) => result.errors), ...crossAccountErrors];
  const warnings = results.flatMap((result) => result.warnings);

  return {
    platforms,
    results,
    summary: {
      errors,
      warnings,
      isValid: errors.length === 0,
    },
    accounts: params.accounts,
  };
}
