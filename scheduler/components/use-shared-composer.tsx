"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import { Feature } from "@prisma/client";
import { canFitImageIssue } from "@simple-post/sdk/image-fit";

import { ComposerPlatformOptions } from "@/components/composer-platform-options";
import { DestinationSummary } from "@/components/destination-summary";
import { ComposerSubmitNotice } from "@/components/visual/composer-submit-notice";
import { ComposerValidation } from "@/components/visual/composer-validation";
import { useComposerUploads } from "@/components/workspaces/uploads";
import { VideoPlacement } from "@/features/platform-options/video-placement";
import { YouTubeVisibility } from "@/features/platform-options/youtube-visibility";
import { PlatformPostPreview } from "@/features/platform-preview";
import { useAccounts } from "@/hooks/use-accounts";
import { useFeatures } from "@/hooks/use-features";
import { reconnectHref } from "@/lib/accounts/reconnect-navigation";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { tagPostContent } from "@/lib/link-utm/apply";
import { normalizeLinkUtm } from "@/lib/link-utm/schema";
import { getMainFieldCharCounterState, getMaxTextLength } from "@/lib/message-length-ui";
import { hasImageContent } from "@/lib/validation/image-content";
import { validatePostForResolvedAccounts } from "@/lib/validation/post-validation";
import type { ValidationResultByPlatform } from "@/lib/validation/post-validation";
import type { AccountOverridesMap, MediaFile, PostingMode, SocialPost } from "@/types";

import { AccountSelector } from "./account-selector";
import { WebImageFitReview } from "./image-fit-review";
import { PostContentEditor } from "./post-content-editor";
import { usePostDraft } from "./post-draft-context";
import { TikTokSettings } from "./tiktok-settings";

export interface SharedComposerOptions {
  /** How the post is validated: "draft" shows only image-fit issues, any other mode shows every issue. */
  postingMode: PostingMode;
  /** TikTok's publish consent is collected when the post will be published from this form. */
  requireTikTokConsent: boolean;
  tiktokConsentId: string;
  /** The per-account settings page for a selected account (the gear next to each account). */
  advancedHref: (accountId: string) => string;
  onSelectionChange?: (accountIds: string[]) => void;
  onScheduleVideo?: () => void;
  /** Saved posts keep their TikTok interaction settings; only newly selected accounts get the defaults. */
}

/**
 * Everything the Personal and team workspace composers share: destinations
 * with per-account settings, content and media, thread, video placement,
 * auto-repost, TikTok settings, validation and the per-network preview.
 *
 * The state lives in the surrounding PostDraftProvider. When the draft belongs
 * to a team workspace, accounts and uploads come from that workspace; server
 * checks that read Personal storage (remote media preflight and image
 * fitting) stay Personal-only, and the team post is fully validated again when
 * the approved version is scheduled.
 */
export function useSharedComposer({
  postingMode,
  requireTikTokConsent,
  tiktokConsentId,
  advancedHref,
  onSelectionChange,
  onScheduleVideo,
}: SharedComposerOptions) {
  const { copy } = useUiCopy();
  const draft = usePostDraft();
  const {
    message,
    media,
    selectedAccountIds,
    accountOptions,
    accountOverrides,
    repostSettings,
    linkUtm,
    firstComment,
    thread,
    setMessage,
    setMedia,
    setSelectedAccountIds,
    setAccountOptions,
    setAccountOverrideMedia,
    setAccountOverrideThread,
    setRepostSettings,
    setLinkUtm,
    setFirstComment,
    addThreadSegment,
    removeThreadSegment,
    updateThreadSegmentMessage,
    updateThreadSegmentMedia,
  } = draft;
  const workspaceId = draft.workspaceId ?? null;
  const serverChecks = !workspaceId;

  const { hasFeature } = useFeatures();
  const imageFittingEnabled = serverChecks && hasFeature(Feature.IMAGE_FITTING);
  const bigBangEnabled = hasFeature(Feature.BIGBANG);
  const linkUtmEnabled = hasFeature(Feature.BIGBANG);
  const firstCommentFeatureEnabled = serverChecks && hasFeature(Feature.BIGBANG);
  const { data: accounts = [], isLoading: accountsLoading } = useAccounts(workspaceId);
  const uploads = useComposerUploads(workspaceId);
  const [uploadsInFlight, setUploadsInFlight] = useState<Record<string, boolean>>({});
  const uploading = Object.values(uploadsInFlight).some(Boolean);
  const setUploading = useCallback((key: string, busy: boolean) => {
    setUploadsInFlight((current) => (Boolean(current[key]) === busy ? current : { ...current, [key]: busy }));
  }, []);

  const [serverValidation, setServerValidation] = useState<ValidationResultByPlatform | null>(null);
  const [showImageFit, setShowImageFit] = useState(false);
  const [validationLoading, setValidationLoading] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [tiktokConsent, setTikTokConsent] = useState(false);
  const [contentTouched, setContentTouched] = useState(false);
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const resetFeedback = useCallback(() => {
    setContentTouched(false);
    setSubmitAttempted(false);
  }, []);

  const enabledOverrides = useMemo<AccountOverridesMap>(
    () =>
      selectedAccountIds.reduce((acc, accountId) => {
        const override = accountOverrides[accountId];
        if (override?.enabled) {
          acc[accountId] = {
            message: override.message,
            media: override.media,
            ...(override.thread ? { thread: override.thread } : {}),
          };
        }
        return acc;
      }, {} as AccountOverridesMap),
    [accountOverrides, selectedAccountIds],
  );
  const campaign = useMemo(() => (linkUtmEnabled ? normalizeLinkUtm(linkUtm) : null), [linkUtmEnabled, linkUtm]);
  const tagged = useMemo(
    () => tagPostContent({ message, thread, accountOverrides: enabledOverrides }, campaign),
    [campaign, enabledOverrides, message, thread],
  );
  const shouldPreflightImages = useMemo(
    () => hasImageContent({ media, accountOptions, accountOverrides: enabledOverrides, thread }),
    [accountOptions, enabledOverrides, media, thread],
  );

  const selectedAccounts = useMemo(
    () => accounts.filter((account) => selectedAccountIds.includes(account.id)),
    [accounts, selectedAccountIds],
  );
  const previewAccounts = useMemo(
    () =>
      selectedAccountIds.flatMap((accountId) => {
        const account = accounts.find((candidate) => candidate.id === accountId);
        return account ? [account] : [];
      }),
    [accounts, selectedAccountIds],
  );
  const selectedTikTokAccounts = useMemo(
    () => selectedAccounts.filter((account) => account.platform.toLowerCase() === "tiktok"),
    [selectedAccounts],
  );
  const hasSelectedTikTok = selectedTikTokAccounts.length > 0;
  const allowPdf = useMemo(
    () => bigBangEnabled && selectedAccounts.every((account) => account.platform.toLowerCase() === "linkedin"),
    [bigBangEnabled, selectedAccounts],
  );
  const tiktokConsentRequired = hasSelectedTikTok && requireTikTokConsent;

  useEffect(() => {
    if (!tiktokConsentRequired) setTikTokConsent(false);
  }, [tiktokConsentRequired]);

  const localValidation = useMemo<ValidationResultByPlatform | null>(() => {
    if (selectedAccountIds.length === 0 || selectedAccounts.length !== selectedAccountIds.length) return null;
    return validatePostForResolvedAccounts({
      message: tagged.message,
      media,
      accounts: selectedAccounts,
      accountOptions,
      accountOverrides: tagged.accountOverrides,
      thread: tagged.thread && tagged.thread.length > 0 ? tagged.thread : undefined,
      firstComment: firstCommentFeatureEnabled && firstComment.enabled ? firstComment : undefined,
    });
  }, [accountOptions, media, selectedAccountIds, selectedAccounts, tagged, firstComment, firstCommentFeatureEnabled]);

  useEffect(() => {
    setServerValidation(null);
    setValidationError(null);
  }, [localValidation]);

  const validation = serverValidation ?? localValidation;

  const runBackendValidation = useCallback(
    async (signal?: AbortSignal, mediaPreflight = false): Promise<ValidationResultByPlatform | null> => {
      if (selectedAccountIds.length === 0) {
        setServerValidation(null);
        setValidationError(null);
        return null;
      }
      // Team media lives in the private workspace library, which Personal validation cannot read.
      if (!serverChecks) return null;

      setValidationLoading(true);
      try {
        const response = await fetch(`/api/v1/validation${mediaPreflight ? "?mediaPreflight=1" : ""}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message,
            media,
            accountIds: selectedAccountIds,
            accountOptions,
            accountOverrides: enabledOverrides,
            thread: thread.length > 0 ? thread : undefined,
            ...(linkUtmEnabled ? { utm: campaign } : {}),
            firstComment: firstCommentFeatureEnabled && firstComment.enabled ? firstComment : undefined,
          }),
          signal,
        });

        if (!response.ok) {
          const data = await response.json().catch(() => ({}));
          throw new Error(data.error || copy("Validation failed"));
        }

        const data = (await response.json()) as ValidationResultByPlatform;
        setServerValidation(data);
        setValidationError(null);
        return data;
      } catch (error) {
        if (signal?.aborted) return null;
        setValidationError(error instanceof Error ? error.message : copy("Validation failed"));
        setServerValidation(null);
        return null;
      } finally {
        setValidationLoading(false);
      }
    },
    [
      campaign,
      linkUtmEnabled,
      accountOptions,
      copy,
      enabledOverrides,
      firstComment,
      firstCommentFeatureEnabled,
      media,
      message,
      selectedAccountIds,
      serverChecks,
      thread,
    ],
  );

  // Local validation cannot decode remote image bytes, so it cannot know the
  // real format or dimensions. Debounce the authoritative server preflight as
  // the post changes, before the user can schedule an invalid image.
  useEffect(() => {
    if (
      !serverChecks ||
      (postingMode === "draft" && !imageFittingEnabled) ||
      !shouldPreflightImages ||
      selectedAccountIds.length === 0 ||
      selectedAccounts.length !== selectedAccountIds.length
    ) {
      setValidationLoading(false);
      return;
    }

    const controller = new AbortController();
    setValidationLoading(true);
    const timeout = window.setTimeout(() => void runBackendValidation(controller.signal, true), 500);
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [
    imageFittingEnabled,
    postingMode,
    runBackendValidation,
    selectedAccountIds.length,
    selectedAccounts.length,
    serverChecks,
    shouldPreflightImages,
  ]);

  const maxTextLength = useMemo(
    () =>
      getMaxTextLength(
        (validation?.results ?? []).filter((result) => result.usesCommonContent),
        media,
      ),
    [validation, media],
  );
  const charCounter = useMemo(
    () =>
      getMainFieldCharCounterState({
        message: tagged.message ?? "",
        maxTextLength,
        validationResults: validation?.results ?? [],
        requireXCommonContent: true,
      }),
    [maxTextLength, tagged.message, validation?.results],
  );

  const hasComposedContent = useMemo(
    () =>
      message.trim().length > 0 ||
      media.length > 0 ||
      (firstCommentFeatureEnabled && firstComment.enabled) ||
      thread.some((segment) => segment.message.trim().length > 0 || (segment.media?.length ?? 0) > 0) ||
      Object.values(enabledOverrides).some(
        (override) =>
          (override.message ?? "").trim().length > 0 ||
          (override.media?.length ?? 0) > 0 ||
          (override.thread ?? []).some((segment) => segment.message.trim().length > 0),
      ),
    [enabledOverrides, firstComment.enabled, firstCommentFeatureEnabled, media.length, message, thread],
  );
  const shouldShowValidationFeedback = submitAttempted || contentTouched || hasComposedContent;
  const visibleValidationErrors = shouldShowValidationFeedback ? (validation?.summary.errors ?? []) : [];
  const visibleValidationWarnings = shouldShowValidationFeedback ? (validation?.summary.warnings ?? []) : [];
  const canOfferImageFitting =
    imageFittingEnabled &&
    [...visibleValidationErrors, ...visibleValidationWarnings].some((issue) => canFitImageIssue(issue));
  const draftImageFittingRequired =
    postingMode === "draft" &&
    imageFittingEnabled &&
    (validation?.summary.errors ?? []).some((issue) => canFitImageIssue(issue));

  const handleMessageChange = useCallback(
    (value: string) => {
      setContentTouched(true);
      setMessage(value);
    },
    [setMessage],
  );
  const handleMediaChange = useCallback(
    (nextMedia: MediaFile[]) => {
      if (nextMedia.length > 0 || media.length > 0) setContentTouched(true);
      setMedia(nextMedia);
    },
    [media.length, setMedia],
  );
  const handleAddThreadSegment = useCallback(() => {
    setContentTouched(true);
    addThreadSegment();
  }, [addThreadSegment]);
  const handleRemoveThreadSegment = useCallback(
    (index: number) => {
      setContentTouched(true);
      removeThreadSegment(index);
    },
    [removeThreadSegment],
  );
  const handleThreadSegmentMessageChange = useCallback(
    (index: number, value: string) => {
      setContentTouched(true);
      updateThreadSegmentMessage(index, value);
    },
    [updateThreadSegmentMessage],
  );
  const handleThreadSegmentMediaChange = useCallback(
    (index: number, nextMedia: MediaFile[]) => {
      if (nextMedia.length > 0 || (thread[index]?.media?.length ?? 0) > 0) setContentTouched(true);
      updateThreadSegmentMedia(index, nextMedia);
    },
    [thread, updateThreadSegmentMedia],
  );

  // Team workspaces defer server checks until release, but the link count is known while composing.
  const canPublishContent = serverChecks
    ? validation?.summary.isValid === true
    : !localValidation?.summary.errors.some((issue) => issue.code === "too_many_links");

  /** Account, content, validation, TikTok consent and upload checks; callers add their own (schedule, trial). */
  const isContentValid =
    selectedAccountIds.length > 0 &&
    !accountsLoading &&
    selectedAccounts.length === selectedAccountIds.length &&
    (postingMode === "draft" ? !draftImageFittingRequired : canPublishContent) &&
    (postingMode !== "draft" || !imageFittingEnabled || !shouldPreflightImages || !validationLoading) &&
    (postingMode === "draft" || !validationLoading) &&
    (!tiktokConsentRequired || tiktokConsent) &&
    !uploading;

  const destinations = (
    <AccountSelector
      workspaceId={workspaceId}
      selectedAccountIds={selectedAccountIds}
      onSelectionChange={(ids) => {
        setSelectedAccountIds(ids);
        onSelectionChange?.(ids);
      }}
      title={copy("Post to")}
      showAdvancedButton
      getAdvancedHref={advancedHref}
      layout="row"
    />
  );

  const content = ({ maxThreadSegments }: { maxThreadSegments?: number | null } = {}) => (
    <PostContentEditor
      id="message"
      message={message}
      onMessageChange={handleMessageChange}
      media={media}
      onMediaChange={handleMediaChange}
      onScheduleVideo={onScheduleVideo}
      maxTextLength={maxTextLength}
      charCounter={charCounter}
      onPasteMedia={() => setContentTouched(true)}
      uploadProps={{
        pdfEnabled: bigBangEnabled,
        allowPdf,
        ...(uploads
          ? {
              storeFile: uploads.storeFile,
              maxFileSize: uploads.maxFileSize,
              onUploadingChange: (busy) => setUploading("message", busy),
            }
          : {}),
      }}
      thread={{
        segments: thread,
        split: {
          platforms: selectedAccounts
            .filter((account) => !enabledOverrides[account.id])
            .map((account) => account.platform),
          campaign,
          setReplies: draft.setSplitReplies,
        },
        onAdd: handleAddThreadSegment,
        onRemove: handleRemoveThreadSegment,
        onMessageChange: handleThreadSegmentMessageChange,
        onMediaChange: handleThreadSegmentMediaChange,
        maxThreadSegments,
        ...(uploads
          ? { onUploadingChange: (index: number, busy: boolean) => setUploading(`thread:${index}`, busy) }
          : {}),
      }}
    />
  );

  const mediaOptions = (
    <>
      <VideoPlacement
        accounts={selectedAccounts}
        media={media}
        overrides={enabledOverrides}
        options={accountOptions}
        onChange={setAccountOptions}
        instagramPublishing={bigBangEnabled}
      />
      <YouTubeVisibility accounts={selectedAccounts} options={accountOptions} onChange={setAccountOptions} />
    </>
  );

  const platformOptions = (
    <ComposerPlatformOptions
      accounts={selectedAccounts}
      accountOptions={accountOptions}
      linkUtm={linkUtmEnabled ? { value: linkUtm, onChange: setLinkUtm } : undefined}
      firstComment={
        firstCommentFeatureEnabled
          ? {
              value: firstComment,
              onChange: (next) => {
                setContentTouched(true);
                setFirstComment(next);
              },
            }
          : undefined
      }
      repost={{ value: repostSettings, onChange: setRepostSettings }}
      tiktok={
        hasSelectedTikTok ? (
          <TikTokSettings
            workspaceId={workspaceId}
            accounts={selectedTikTokAccounts}
            accountOptions={accountOptions}
            onAccountOptionsChange={setAccountOptions}
            consent={
              tiktokConsentRequired
                ? { id: tiktokConsentId, checked: tiktokConsent, onCheckedChange: setTikTokConsent }
                : undefined
            }
          />
        ) : null
      }
    />
  );

  const validationFeedback = (
    <>
      {imageFittingEnabled && showImageFit && (
        <WebImageFitReview
          names={Object.fromEntries(
            selectedAccounts.map((account) => [
              account.id,
              account.platform + " · " + (account.username || account.displayName || account.platformAccountId),
            ]),
          )}
          content={{ media, accountOptions, accountOverrides: enabledOverrides, thread }}
          accountIds={selectedAccountIds}
          message={message}
          onClose={() => setShowImageFit(false)}
          onApply={(fitted) => {
            setMedia(fitted.media);
            if (fitted.accountOptions) setAccountOptions(fitted.accountOptions);
            for (const [id, override] of Object.entries(fitted.accountOverrides ?? {})) {
              if (override.media) setAccountOverrideMedia(id, override.media);
              if (override.thread) setAccountOverrideThread(id, override.thread);
            }
            for (const [index, segment] of (fitted.thread ?? []).entries())
              updateThreadSegmentMedia(index, segment.media ?? []);
            setShowImageFit(false);
            setServerValidation(null);
            setContentTouched(true);
          }}
        />
      )}
      <ComposerValidation
        errors={visibleValidationErrors}
        warnings={visibleValidationWarnings}
        accounts={validation?.accounts}
        failure={shouldShowValidationFeedback ? validationError : undefined}
        onFitImages={canOfferImageFitting ? () => setShowImageFit(true) : undefined}
      />
    </>
  );

  /** Sits above the submit button. `returnTo` is where a finished reconnection comes back to. */
  const submitNotice = (returnTo: string, onReconnect?: () => boolean | void) => (
    <ComposerSubmitNotice
      accounts={selectedAccounts}
      validation={validation}
      showErrors={submitAttempted}
      failure={validationError}
      draft={postingMode === "draft"}
      reconnectHref={(accountId) => reconnectHref(accountId, returnTo, workspaceId ?? undefined)}
      onReconnect={onReconnect}
      onRemove={(accountId) => setSelectedAccountIds(selectedAccountIds.filter((id) => id !== accountId))}
    />
  );

  const summary = (workspace?: string) => (
    <DestinationSummary
      workspace={workspace}
      accounts={selectedAccounts}
      options={accountOptions}
      overrides={enabledOverrides}
      validation={shouldShowValidationFeedback ? validation : null}
      advancedHref={advancedHref}
      draft={postingMode === "draft"}
      checking={validationLoading}
      failed={!!validationError}
    />
  );
  const preview = (
    previewDate: Date | null | undefined,
    platformTimes?: Record<string, string>,
    quotedPost?: SocialPost | null,
  ) => {
    const shown = tagPostContent({ message, thread, accountOverrides }, campaign);
    return (
      <PlatformPostPreview
        message={shown.message ?? ""}
        media={media}
        selectedAccounts={previewAccounts}
        accountOptions={accountOptions}
        accountOverrides={shown.accountOverrides ?? accountOverrides}
        thread={shown.thread ?? thread}
        previewDate={previewDate}
        quote={{ post: quotedPost, accounts }}
        platformTimes={platformTimes}
        pdfPreviewEnabled={bigBangEnabled}
      />
    );
  };

  return {
    draft,
    workspaceId,
    accounts,
    accountsLoading,
    selectedAccounts,
    enabledOverrides,
    imageFittingEnabled,
    firstCommentFeatureEnabled,
    shouldPreflightImages,
    validation,
    validationLoading,
    runBackendValidation,
    uploading,
    isContentValid,
    setSubmitAttempted,
    resetFeedback,
    sections: {
      destinations,
      content,
      mediaOptions,
      platformOptions,
      validationFeedback,
      submitNotice,
      summary,
      preview,
    },
  };
}
