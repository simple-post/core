import {
  fitRemoteImagesForAccounts,
  hydrateRemoteMediaSizesForAccounts,
  ImageFitError,
  ImageFitSourceUnavailableError,
  type FirstCommentSettings,
  type ImageFit,
  type ThreadSegment,
  type ValidationIssue,
} from "@simple-post/sdk";
import { getDisplayMessage } from "@simple-post/sdk/validation";

import { isPreviewOnlyTokenMetadata } from "@/lib/accounts/account-state";
import { usesInstagramFacebookLogin } from "@/lib/accounts/instagram-facebook";
import { appSettings } from "@/lib/config/runtime";
import { requireBigBang, requireImageFitting } from "@/lib/features";
import { serverMessage } from "@/lib/i18n/server";
import { mediaSourceExpiredError } from "@/lib/mcp/tool-errors";
import { recordFittedSource } from "@/lib/media-library/usage";
import { allowedPlatforms } from "@/lib/outbound-mentions";
import { assertInstagramPublishingAccess } from "@/lib/posting/instagram-publishing-access";
import { prisma } from "@/lib/prisma";
import { decryptTokenMetadata } from "@/lib/security/connected-account-secrets";
import { ForbiddenError as MentionDenied, BadRequestError } from "@/lib/utils/errors";
import { hasUnavailableStorage, queueStorageDeletion } from "@/lib/utils/storage-lifecycle";
import { validateAccountReadiness } from "@/lib/validation/account-readiness";
import { validatePostForResolvedAccounts } from "@/lib/validation/post-validation";
import type { AccountOptionsMap, AccountOverridesMap, ConnectedAccount, MediaFile } from "@/types";

import type { ValidationResultByPlatform } from "./post-validation";

function addMediaInspectionFailures(
  validation: ValidationResultByPlatform,
  failures: ValidationIssue[],
): ValidationResultByPlatform {
  for (const failure of failures) {
    const result = validation.results.find((candidate) => candidate.accountId === failure.meta?.accountId);
    if (result) {
      if (failure.severity === "warning") result.warnings.push(failure);
      else {
        result.errors.push(failure);
        result.isValid = false;
      }
    }
    if (failure.severity === "warning") validation.summary.warnings.push(failure);
    else validation.summary.errors.push(failure);
  }

  validation.summary.isValid = validation.summary.errors.length === 0;
  return validation;
}

export async function validatePostForAccounts(params: {
  checkAccountReadiness?: boolean;
  imageFit?: ImageFit;
  userId: string;
  workspaceId?: string;
  message: string;
  media: MediaFile[];
  accountIds: string[];
  accountOptions?: AccountOptionsMap;
  accountOverrides?: AccountOverridesMap;
  thread?: ThreadSegment[];
  firstComment?: FirstCommentSettings;
}): Promise<ValidationResultByPlatform> {
  if (params.imageFit) await requireImageFitting(params.userId);
  if (params.firstComment?.enabled) await requireBigBang(params.userId);
  const accounts = await prisma.connectedAccount.findMany({
    where: {
      userId: params.userId,
      workspaceId: params.workspaceId ?? null,
      id: { in: params.accountIds },
    },
  });
  const tags = accounts.filter((a) =>
    Object.entries(params.accountOptions?.[a.id] ?? {}).some(
      ([k, v]) =>
        [
          "linkedinMentions",
          "facebookMentions",
          "facebookTags",
          "instagramTags",
          "collaborators",
          "userTags",
          "taggedUserIds",
        ].includes(k) &&
        Array.isArray(v) &&
        v.length > 0,
    ),
  );
  if (tags.length > 0) {
    const platforms = await allowedPlatforms(params.userId);
    if (tags.some((a) => !platforms.includes(a.platform)))
      throw new MentionDenied("Mentions are disabled on this platform.");
  }
  await assertInstagramPublishingAccess(
    params.userId,
    accounts,
    params.accountOptions,
    params.media,
    params.accountOverrides,
  );

  const resolvedAccounts: ConnectedAccount[] = accounts.map((account) => {
    const tokenMetadata = decryptTokenMetadata(account.tokenMetadata);

    return {
      ...account,
      accessToken: "",
      refreshToken: null,
      tokenMetadata: { previewOnly: isPreviewOnlyTokenMetadata(tokenMetadata) },
      previewOnly: isPreviewOnlyTokenMetadata(tokenMetadata),
      instagramViaFacebook: account.platform === "instagram" && usesInstagramFacebookLogin(tokenMetadata),
    };
  });

  if (params.imageFit) {
    if (resolvedAccounts.length !== new Set(params.accountIds).size)
      throw new BadRequestError(serverMessage("One or more accounts were not found"));
    const { media, thread, accountOverrides, accountOptions } = params;
    if (await hasUnavailableStorage(prisma, params.userId, { media, thread, accountOverrides, accountOptions }))
      throw mediaSourceExpiredError();
    try {
      await fitRemoteImagesForAccounts(
        params,
        resolvedAccounts,
        params.imageFit,
        params.userId,
        async (url, original) => {
          await prisma.$transaction((tx) => queueStorageDeletion(tx, params.userId, url));
          if (original && !params.workspaceId && appSettings.POST_MEDIA_SECRET)
            await recordFittedSource(params.userId, original, url);
        },
      );
    } catch (error) {
      if (error instanceof ImageFitSourceUnavailableError) throw mediaSourceExpiredError();
      // The SDK writes these for the person who asked to fit. Keep the guidance
      // instead of letting it fall through as an unexpected 500.
      if (error instanceof ImageFitError) throw new BadRequestError(getDisplayMessage(error) ?? error.message);
      throw error;
    }
  }

  // Never trust caller-provided byte counts for URL-backed media. This shared
  // boundary is used by the HTTP API, MCP tools, and scheduled posts. Updating
  // the objects in place also ensures create/update callers persist the
  // measured value instead of 0 or stale metadata.
  const inspectionFailures = await hydrateRemoteMediaSizesForAccounts({
    media: params.media,
    accounts: resolvedAccounts,
    accountOptions: params.accountOptions,
    accountOverrides: params.accountOverrides,
    thread: params.thread,
  });

  const validation = validatePostForResolvedAccounts({
    mediaFormatHints: false,
    message: params.message,
    media: params.media,
    accounts: resolvedAccounts,
    accountOptions: params.accountOptions,
    accountOverrides: params.accountOverrides,
    thread: params.thread,
    firstComment: params.firstComment,
  });

  addMediaInspectionFailures(validation, inspectionFailures);
  if (params.checkAccountReadiness !== false) await validateAccountReadiness(validation, params);
  return validation;
}
