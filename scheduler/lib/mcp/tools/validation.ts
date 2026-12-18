import { Feature } from "@prisma/client";
import {
  FirstCommentSettingsSchema,
  ImageFitSchema,
  canFitImageIssue,
  IMAGE_FIT_HELP,
  AccountIdsSchema,
  AccountOptionsMapSchema,
  type FirstCommentSettings,
} from "@simple-post/sdk";
import { copyDisplayMessage } from "@simple-post/sdk/validation";
import { z } from "zod";

import { hasFeature, requireBigBang } from "@/lib/features";
import { serverT } from "@/lib/i18n/server";
import { validationMessage } from "@/lib/i18n/validation-display";
import { resolveCampaignUtm } from "@/lib/link-utm/access";
import { tagPostContent } from "@/lib/link-utm/apply";
import { LINK_UTM_DESCRIPTION, LinkUtmSchema } from "@/lib/link-utm/schema";
import { mediaLogger, serializeError } from "@/lib/logger";
import { ingestPostMedia } from "@/lib/media-ingestion";
import { prisma } from "@/lib/prisma";
import { queueStorageDeletion } from "@/lib/utils/storage-lifecycle";
import { hasDocumentMedia } from "@/lib/validation/document-content";
import type { ValidationResultByPlatform } from "@/lib/validation/post-validation";
import { validatePostForAccounts } from "@/lib/validation/sdk-validation";
import type { AccountOverridesMap, MediaFile, ThreadSegment } from "@/types";

import { resolveMcpAccountOptions } from "./account-options";
import { mcpAccountIdentitySchema } from "./accounts";
import {
  assertOverridesTargetAccounts,
  getMcpAccountOverridesSchema,
  getMcpMediaArraySchema,
  MCP_ACCOUNT_OVERRIDES_DESCRIPTION,
  mcpMediaArrayWithDocumentsSchema,
  mcpThreadSchema,
  toAccountOverrides,
  toMediaFiles,
  toThreadSegments,
} from "./media-schema";

export function createValidatePostSchema(includeDocuments = false) {
  return z.object({
    imageFit: ImageFitSchema.optional(),
    message: z.string().describe("The post text content"),
    accountIds: AccountIdsSchema.describe(
      "IDs of connected accounts to validate against. Use list_accounts to get available IDs.",
    ),
    accountOptions: AccountOptionsMapSchema.optional().describe(
      'Platform settings keyed by account ID, not platform name. For Instagram or Facebook video placement use post (default), story, or both. TikTok defaults to PUBLIC_TO_EVERYONE when privacy is omitted. Pass privacyLevel to override, e.g. {"ACCOUNT_ID":{"privacyLevel":"SELF_ONLY"}} for only me. Explicit privacyLevel or legacy visibility choices are preserved. Use get_tiktok_creator_info to inspect allowed choices. For TikTok photo carousels pass 1–35 image URLs, autoAddMusic (defaults to true for photo Direct Post; pass false for no music), photoCoverIndex (zero-based, default 0), title (90 characters, defaults to the start of message), and description (4000 characters, defaults to the full message including hashtags). Set publishMode:"draft" to upload to the TikTok inbox and manually add music/edit/publish; omit autoAddMusic or set false. Use postingMode:"now" (or "schedule") for the upload to run; postingMode:"draft" only saves a SimplePost draft. Also supports allowComment, allowDuet, allowStitch and commercial disclosure choices.',
    ),
    media: getMcpMediaArraySchema(includeDocuments)
      .optional()
      .describe(
        includeDocuments
          ? "Optional images, videos, or a LinkedIn PDF document to validate alongside the text. Each item needs a public URL (user-provided or returned by upload_media)."
          : "Optional images/videos to validate alongside the text. Each item needs a public URL (user-provided or returned by upload_media).",
      ),
    thread: mcpThreadSchema,
    accountOverrides: getMcpAccountOverridesSchema(includeDocuments)
      .optional()
      .describe(MCP_ACCOUNT_OVERRIDES_DESCRIPTION),
    utm: LinkUtmSchema.optional().describe(LINK_UTM_DESCRIPTION),
    firstComment: FirstCommentSettingsSchema.optional().describe(
      "Optional first comment to post automatically after publishing. Set enabled: true, text to the comment body, and delayMinutes to 0 for immediate posting or a positive number of minutes (up to 10080 / 7 days) to delay it. Supported with default permissions on X, Bluesky, Threads, LinkedIn, and Telegram, and on Facebook, Instagram, and YouTube when comment permissions are granted.",
    ),
  });
}

export const validatePostSchema = createValidatePostSchema(false);
type ValidatePostInput = z.infer<ReturnType<typeof createValidatePostSchema>>;

const validationIssueSchema = z.object({
  code: z.string(),
  severity: z.enum(["error", "warning"]),
  actual: z.number().optional(),
  limit: z.number().optional(),
  message: z.string(),
  field: z.string().optional(),
});

export const validationAccountSchema = mcpAccountIdentitySchema.extend({
  isValid: z.boolean(),
  errors: z.array(validationIssueSchema),
  warnings: z.array(validationIssueSchema),
});

export function createValidatePostOutputSchema(includeDocuments = false) {
  return z.object({
    ...(includeDocuments ? { utm: LinkUtmSchema.optional() } : {}),
    imageFitHelp: z.string().optional(),
    fittedMedia: getMcpMediaArraySchema(includeDocuments)
      .optional()
      .describe(
        "The media as SimplePost stored it: imported into SimplePost storage, and fitted when imageFit was set. Reuse these items in create_post so the published bytes are the ones that were checked and nothing is imported twice.",
      ),
    fittedAccountOptions: AccountOptionsMapSchema.optional(),
    kind: z.literal("validation"),
    message: z.string().describe("The post text that was validated, echoed back so the UI can show a preview."),
    mediaCount: z.number().describe("Number of media items that were validated alongside the message."),
    isValid: z.boolean(),
    platforms: z.array(z.string()),
    accounts: z.array(validationAccountSchema),
    summary: z.object({
      accountCount: z.number(),
      mediaCount: z.number(),
      errorCount: z.number(),
      warningCount: z.number(),
    }),
  });
}

export const validatePostOutputSchema = createValidatePostOutputSchema(false);
type ValidatePostOutput = z.infer<ReturnType<typeof createValidatePostOutputSchema>>;

/**
 * Validates content that the caller has already materialized as SDK types.
 *
 * Image fitting rewrites `input.media`, `input.thread` and `input.accountOptions`
 * in place, so callers that persist the post keep the fitted values — including
 * the parts the MCP wire schemas cannot express, such as media IDs
 * and `contentType`. Never round-trip the returned `fittedMedia` back through
 * `toMediaFiles`; read the arrays passed in here instead.
 */
export async function validateResolvedPost(
  userId: string,
  input: {
    checkAccountReadiness?: boolean;
    imageFit?: z.infer<typeof ImageFitSchema>;
    message: string;
    accountIds: string[];
    accountOptions?: z.infer<typeof AccountOptionsMapSchema>;
    accountOverrides?: AccountOverridesMap;
    media: MediaFile[];
    thread?: ThreadSegment[];
    firstComment?: FirstCommentSettings;
  },
): Promise<ValidatePostOutput> {
  const result = await validatePostForAccounts({
    checkAccountReadiness: input.checkAccountReadiness,
    imageFit: input.imageFit,
    userId,
    message: input.message,
    media: input.media,
    accountIds: input.accountIds,
    accountOptions: input.accountOptions,
    accountOverrides: input.accountOverrides,
    thread: input.thread,
    firstComment: input.firstComment,
  });

  return await toMcpValidationResult(userId, input, result);
}

/**
 * Shapes a finished validation run as the MCP `validation` payload.
 *
 * `create_post` calls `validatePostForAccounts` itself because it also needs the
 * resolved `ConnectedAccount` rows for billing and quote targets, which this
 * shape drops. Sharing the mapping keeps the two write tools from drifting.
 */
export async function toMcpValidationResult(
  userId: string,
  input: {
    imageFit?: z.infer<typeof ImageFitSchema>;
    message: string;
    accountOptions?: z.infer<typeof AccountOptionsMapSchema>;
    media: MediaFile[];
  },
  result: ValidationResultByPlatform,
): Promise<ValidatePostOutput> {
  return {
    imageFitHelp:
      [...result.summary.errors, ...(result.summary.warnings ?? [])].some((issue) => canFitImageIssue(issue)) &&
      (await hasFeature(userId, Feature.IMAGE_FITTING))
        ? serverT(IMAGE_FIT_HELP)
        : undefined,
    // Return a wire-safe copy; persistence and dispatch still need the internal
    // media IDs and contentType added by ingestion and image fitting.
    fittedMedia: mcpMediaArrayWithDocumentsSchema.parse(input.media),
    fittedAccountOptions: input.accountOptions,
    kind: "validation" as const,
    message: input.message,
    mediaCount: input.media.length,
    isValid: result.summary.isValid,
    platforms: result.platforms,
    accounts: result.results.map((r) => {
      const account = result.accounts.find((a) => a.id === r.accountId);
      return {
        accountId: r.accountId,
        platform: r.platform,
        username: account?.username ?? null,
        displayName: account?.displayName ?? null,
        profilePicture: account?.profilePicture ?? null,
        isValid: r.isValid,
        errors: r.errors.map((e) =>
          copyDisplayMessage(e, {
            message: validationMessage(e),
            field: e.field,
            code: e.code,
            severity: e.severity,
            actual: e.actual,
            limit: e.limit,
          }),
        ),
        warnings: r.warnings.map((w) =>
          copyDisplayMessage(w, {
            message: validationMessage(w),
            field: w.field,
            code: w.code,
            severity: w.severity,
            actual: w.actual,
            limit: w.limit,
          }),
        ),
      };
    }),
    summary: {
      accountCount: result.results.length,
      mediaCount: input.media.length,
      errorCount: result.summary.errors.length,
      warningCount: result.summary.warnings.length,
    },
  };
}

/** MCP `validate_post` entry point: materializes wire input, then validates it. */
export async function validatePost(userId: string, input: ValidatePostInput): Promise<ValidatePostOutput> {
  const accountIds = [...new Set(input.accountIds)];
  const mediaFiles = toMediaFiles(input.media);
  const threadSegments = toThreadSegments(input.thread);
  const accountOverrides = toAccountOverrides(input.accountOverrides);
  if (hasDocumentMedia({ media: mediaFiles, thread: threadSegments, accountOverrides })) {
    await requireBigBang(userId);
  }
  assertOverridesTargetAccounts(accountOverrides, accountIds);
  const accountOptions = await resolveMcpAccountOptions(userId, accountIds, input.accountOptions, mediaFiles);

  // Import before checking, exactly as create_post does. A preflight that
  // inspects the caller's URL answers a different question from the tool that
  // publishes: the import is where the size ceiling, completeness checks and
  // redirect-free storage URLs come from. The imported items go back to the
  // caller as `fittedMedia`, so a follow-up create reuses them instead of
  // importing the same source a second time.
  //
  // Importing can itself fail — an unreachable URL, a page instead of an image,
  // a storage outage. A preflight reports rather than aborts, so fall back to
  // the caller's own media: byte inspection checks the same URL and raises the
  // per-account error, which keeps the rest of the post's feedback intact
  // instead of replacing it with a single thrown failure.
  const ingested = await ingestPostMedia(
    userId,
    { media: mediaFiles, thread: threadSegments, accountOptions, accountOverrides },
    {
      onUploaded: async (url) => {
        await prisma.$transaction((tx) => queueStorageDeletion(tx, userId, url));
      },
    },
  ).catch((error: unknown) => {
    mediaLogger.warn({ err: serializeError(error) }, "MCP validation could not import media; checking the source URLs");
    return undefined;
  });
  const ingestedThread = ingested?.thread ?? threadSegments;
  const utm = await resolveCampaignUtm(userId, input.utm);
  const tagged = tagPostContent(
    {
      message: input.message,
      thread: ingestedThread,
      accountOverrides: ingested?.accountOverrides ?? accountOverrides,
    },
    utm,
  );

  return await validateResolvedPost(userId, {
    imageFit: input.imageFit,
    message: tagged.message,
    accountIds,
    accountOptions: ingested?.accountOptions ?? accountOptions,
    accountOverrides: tagged.accountOverrides,
    media: ingested?.media ?? mediaFiles,
    thread: tagged.thread?.length ? tagged.thread : undefined,
    firstComment: input.firstComment,
  });
}
