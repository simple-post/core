"use client";

import type React from "react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useRouter } from "next/navigation";

import { Feature } from "@prisma/client";
import { canFitImageIssue } from "@simple-post/sdk/image-fit";
import { useQueryClient } from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";
import { toast } from "sonner";

import { TrialLimitNotice, useTrialPostAllowance } from "@/components/billing/trial-post-allowance";
import { ComposerPlatformOptions } from "@/components/composer-platform-options";
import { DestinationSummary } from "@/components/destination-summary";
import { HelpLink } from "@/components/help-link";
import { useComposerSchedule } from "@/components/scheduling/composer-schedule";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useLeaveGuard } from "@/components/unsaved-changes";
import { ComposerSubmitNotice } from "@/components/visual/composer-submit-notice";
import { ComposerValidation } from "@/components/visual/composer-validation";
import { VideoPlacement } from "@/features/platform-options/video-placement";
import { YouTubeVisibility } from "@/features/platform-options/youtube-visibility";
import { PlatformPostPreview } from "@/features/platform-preview";
import { useAccounts } from "@/hooks/use-accounts";
import { useFeatures } from "@/hooks/use-features";
import { useSubmitPost } from "@/hooks/use-mutations";
import { usePostSeries } from "@/hooks/use-post-series";
import { usePost } from "@/hooks/use-posts";
import { reconnectHref } from "@/lib/accounts/reconnect-navigation";
import { getAccountDisplayName } from "@/lib/config";
import { scheduledMessage, scheduledTimeMessage } from "@/lib/i18n/scheduled-time-display";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { tagPostContent } from "@/lib/link-utm/apply";
import { normalizeLinkUtm } from "@/lib/link-utm/schema";
import { logClientError } from "@/lib/logger/client";
import { getMainFieldCharCounterState, getMaxTextLength } from "@/lib/message-length-ui";
import {
  failPendingPostingResults,
  isInstagramPhoto,
  postingOutcomeUncertain,
  mergePostingProgressResult,
  mergePostingProgressResults,
} from "@/lib/posting/progress-client";
import type { PostingProgressResult } from "@/lib/posting/progress-client";
import type { StoredRepeatRule } from "@/lib/posting/repeat-dates";
import { longestThreadLength } from "@/lib/posting/thread-length";
import { platformsMissingQuoteSource } from "@/lib/quote/targets";
import {
  canStaggerPlatforms,
  resolveScheduleTimes,
  staggeredScheduleErrors,
} from "@/lib/scheduling/per-platform-times";
import { webAccountOptions } from "@/lib/scheduling/web-options";
import { isScheduledTimeError } from "@/lib/utils/api-response-error";
import { hasImageContent } from "@/lib/validation/image-content";
import { validatePostForResolvedAccounts } from "@/lib/validation/post-validation";
import type { ValidationResultByPlatform } from "@/lib/validation/post-validation";
import {
  getDraftScheduledFor,
  getLocalScheduledDateTimeError,
  parseLocalScheduledDateTime,
} from "@/lib/validations/scheduled-time";
import type {
  AccountOptionsMap,
  AccountOverridesMap,
  MediaFile,
  PostingMode,
  SocialPost,
  ThreadSegment,
} from "@/types";

import { AccountSelector } from "./account-selector";
import { ComposerColumns } from "./composer-columns";
import { CreatePostForm } from "./create-post-form";
import { type ExistingPostMode, normalizeDelayHours, normalizeFirstCommentDelayMinutes } from "./edit-post-draft";
import { WebImageFitReview } from "./image-fit-review";
import { PostContentEditor } from "./post-content-editor";
import { usePostDraft } from "./post-draft-context";
import { PostLinksModal } from "./post-links-modal";
import { QuotePostCard } from "./quote-post-card";
import { SchedulePicker } from "./schedule-picker";
import { CategoryPicker } from "./scheduling/category-picker";
import { TikTokSettings } from "./tiktok-settings";

interface PostFormProps {
  mode: "create" | "duplicate" | "edit" | "retry";
  existingPost?: SocialPost;
}

type ValidationResponse = ValidationResultByPlatform;

export function PostForm({ mode, existingPost }: PostFormProps) {
  if (mode === "create") {
    return <CreatePostForm />;
  }

  if (!existingPost) {
    return null;
  }

  return <EditPostForm existingPost={existingPost} mode={mode} />;
}

/**
 * Edits, retries, or duplicates an existing post. Its content lives in the
 * route layout's PostDraftProvider, so the per-account customize page shares
 * it and navigating there and back keeps every change.
 */
function EditPostForm({ existingPost, mode }: { existingPost: SocialPost; mode: ExistingPostMode }) {
  const { copy, locale } = useUiCopy();
  const isRetry = mode === "retry";
  const isDuplicate = mode === "duplicate";
  const isCreating = isDuplicate;
  const formPath = `/posts/${existingPost.id}/${isDuplicate ? "duplicate" : "edit"}`;
  const router = useRouter();
  const queryClient = useQueryClient();
  const {
    expectedUpdatedAt,
    message,
    media,
    selectedAccountIds,
    postingMode,
    scheduledDate,
    scheduledTime,
    accountOptions,
    accountOverrides,
    linkUtm,
    setLinkUtm,
    repostSettings,
    setRepostSettings,
    firstComment,
    thread,
    quotePostId,
    setMessage,
    setMedia,
    setSelectedAccountIds,
    setPostingMode,
    setScheduledDate,
    setScheduledTime,
    setAccountOptions,
    setAccountOverrideMedia,
    setAccountOverrideThread,
    setFirstComment,
    setThread,
    setSplitReplies,
    setQuotePostId,
    addThreadSegment,
    removeThreadSegment,
    updateThreadSegmentMessage,
    updateThreadSegmentMedia,
    saveRecoveryDraft,
    clearRecoveryDraft,
    resetDraft,
    markSaved,
  } = usePostDraft();
  const leaveGuard = useLeaveGuard();
  const [showPostLinksModal, setShowPostLinksModal] = useState(false);
  const [outcomeUncertain, setOutcomeUncertain] = useState(false);
  const [receipt, setReceipt] = useState<SocialPost>();
  const [submittedPostId, setSubmittedPostId] = useState<string | undefined>();
  const [postingResults, setPostingResults] = useState<PostingProgressResult[]>([]);
  const [postingRequestError, setPostingRequestError] = useState<string>();
  const [postingSucceeded, setPostingSucceeded] = useState(false);
  const [serverValidation, setServerValidation] = useState<ValidationResponse | null>(null);
  const [showImageFit, setShowImageFit] = useState(false);
  const [validationLoading, setValidationLoading] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [tiktokConsent, setTikTokConsent] = useState(false);
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [saveFailure, setSaveFailure] = useState<string | null>(null);
  const [scheduleError, setScheduleError] = useState<string | null>(null);

  const submitPostMutation = useSubmitPost();
  const { repeat, scheduling } = useComposerSchedule();
  const series = usePostSeries(isCreating ? null : existingPost);
  const repeats = series && series.others > 0 && !existingPost.repeatRule;
  const { hasFeature } = useFeatures();
  const imageFittingEnabled = hasFeature(Feature.IMAGE_FITTING);
  const bigBangEnabled = hasFeature(Feature.BIGBANG);
  const linkUtmEnabled = hasFeature(Feature.BIGBANG);
  const firstCommentFeatureEnabled = hasFeature(Feature.BIGBANG);
  const { data: accounts = [], isLoading: accountsLoading } = useAccounts();
  const { data: quotePost, isLoading: quotePostLoading, isError: quotePostError } = usePost(quotePostId ?? "");

  const selectedAccounts = useMemo(
    () => accounts.filter((account) => selectedAccountIds.includes(account.id)),
    [accounts, selectedAccountIds],
  );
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
    () =>
      hasImageContent({
        media,
        accountOptions,
        accountOverrides: enabledOverrides,
        thread,
      }),
    [accountOptions, enabledOverrides, media, thread],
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
  const tiktokConsentRequired = hasSelectedTikTok && postingMode !== "draft";

  useEffect(() => {
    if (!tiktokConsentRequired) {
      setTikTokConsent(false);
    }
  }, [tiktokConsentRequired]);

  useEffect(() => {
    setScheduleError(null);
  }, [postingMode, scheduledDate, scheduledTime, scheduling.platformTimes, scheduling.perPlatform]);

  const localValidation = useMemo<ValidationResponse | null>(() => {
    if (selectedAccountIds.length === 0 || selectedAccounts.length !== selectedAccountIds.length) {
      return null;
    }

    return validatePostForResolvedAccounts({
      message: tagged.message ?? "",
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
    async (signal?: AbortSignal, mediaPreflight = false): Promise<ValidationResponse | null> => {
      if (selectedAccountIds.length === 0) {
        setServerValidation(null);
        setValidationError(null);
        return null;
      }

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

        const data = (await response.json()) as ValidationResponse;
        setServerValidation(data);
        setValidationError(null);
        return data;
      } catch (error) {
        if (signal?.aborted) {
          return null;
        }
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
      enabledOverrides,
      firstComment,
      firstCommentFeatureEnabled,
      media,
      message,
      selectedAccountIds,
      thread,
      copy,
    ],
  );

  useEffect(() => {
    if (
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

  const canOfferImageFitting =
    imageFittingEnabled &&
    [...(validation?.summary.errors ?? []), ...(validation?.summary.warnings ?? [])].some((issue) =>
      canFitImageIssue(issue),
    );
  const draftImageFittingRequired =
    postingMode === "draft" &&
    imageFittingEnabled &&
    (validation?.summary.errors ?? []).some((issue) => canFitImageIssue(issue));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setReceipt(undefined);
    setSubmittedPostId(undefined);
    setOutcomeUncertain(false);

    // Validate based on posting mode
    if (selectedAccountIds.length === 0) {
      return;
    }

    if (postingMode === "schedule" && (!scheduledDate || !scheduledTime)) {
      return;
    }

    if (postingMode === "schedule") {
      const nextScheduleError = getLocalScheduledDateTimeError(scheduledDate, scheduledTime);
      if (nextScheduleError) {
        setScheduleError(scheduledTimeMessage(nextScheduleError, copy));
        toast.error(scheduledTimeMessage(nextScheduleError, copy));
        return;
      }
    }

    if (postingMode === "now") {
      setPostingRequestError(undefined);
      setPostingResults(
        selectedAccounts.map((account) => ({
          accountId: account.id,
          platform: account.platform,
          accountName: getAccountDisplayName(account),
          instagramPhoto: isInstagramPhoto(account.platform, enabledOverrides[account.id]?.media ?? media),
        })),
      );
      setPostingSucceeded(false);
      setShowPostLinksModal(true);
    }

    try {
      if (postingMode !== "draft" || (imageFittingEnabled && shouldPreflightImages)) {
        const latestValidation = await runBackendValidation(undefined, postingMode === "draft");
        const blockedByValidation =
          !latestValidation ||
          (postingMode === "draft"
            ? latestValidation.summary.errors.some((issue) => canFitImageIssue(issue))
            : !latestValidation.summary.isValid);
        if (blockedByValidation) {
          if (postingMode === "now") {
            setShowPostLinksModal(false);
            setPostingResults([]);
          }
          return;
        }
      }

      // Build the request body - media is already uploaded to R2
      const body: {
        message: string;
        accountIds: string[];
        postingMode: PostingMode;
        expectedUpdatedAt?: string;
        scheduledFor?: string;
        repeatDates?: string[];
        repeatRule?: StoredRepeatRule | null;
        recycledFromId?: string;
        accountOptions?: AccountOptionsMap;
        accountOverrides?: AccountOverridesMap;
        repost?: {
          enabled: boolean;
          delayHours: number;
        };
        firstComment?: {
          enabled: boolean;
          text: string;
          delayMinutes: number;
        };
        media: MediaFile[];
        thread?: ThreadSegment[];
        quotePostId?: string | null;
        categoryId?: string | null;
        accountSchedules?: { accountId: string; scheduledFor: string }[];
        utm?: ReturnType<typeof normalizeLinkUtm>;
      } = {
        message: message.trim(),
        accountIds: selectedAccountIds,
        postingMode,
        ...(!isCreating && { expectedUpdatedAt }),
        media, // Already contains R2 URLs
      };

      // Only add schedule info if scheduling
      if (postingMode === "schedule") {
        // Per-platform times only exist for BIGBANG users; equal times collapse to one scheduledFor.
        const resolution = scheduling.enabled
          ? resolveScheduleTimes({
              accounts: selectedAccounts,
              perPlatform: scheduling.perPlatform,
              platformTimes: scheduling.platformTimes,
              scheduledDate,
              scheduledTime,
              lockedAccountIds: scheduling.lockedAccountIds,
              original: isCreating ? null : scheduling.original,
            })
          : null;
        if (resolution?.kind === "staggered") {
          body.accountSchedules = resolution.accountSchedules;
          if (!isRetry) Object.assign(body, repeat.plan(resolution.earliest));
        } else {
          const scheduledFor =
            resolution?.kind === "single"
              ? resolution.scheduledFor
              : parseLocalScheduledDateTime(scheduledDate, scheduledTime);
          if (!scheduledFor) {
            setScheduleError(copy("Choose a valid date and time before scheduling this post."));
            return;
          }
          body.scheduledFor = scheduledFor.toISOString();
          if (!isRetry) Object.assign(body, repeat.plan(scheduledFor));
        }
      }

      if (scheduling.enabled) {
        // null clears the category of an existing post; a new post only sends one that is set.
        if (!isCreating) body.categoryId = scheduling.categoryId;
        else if (scheduling.categoryId) body.categoryId = scheduling.categoryId;
      }

      const selectedOptions: AccountOptionsMap = {};
      for (const id of selectedAccountIds) {
        if (accountOptions[id]) selectedOptions[id] = accountOptions[id];
        // Retries merge options by account, so clearing saved settings needs an explicit entry.
        else if (isRetry && existingPost.accountOptions?.[id]) selectedOptions[id] = {};
      }

      // PATCH leaves omitted fields unchanged. Replace the edited collections,
      // including when the last item was removed.
      body.accountOptions = webAccountOptions(selectedOptions, selectedAccounts) ?? (isCreating ? undefined : {});
      if (isRetry) {
        // The server retains all destinations on retry but replaces the entire override map.
        body.accountOverrides = { ...enabledOverrides };
        for (const id of existingPost.accountIds) {
          const saved = existingPost.accountOverrides?.[id];
          if (saved && !selectedAccountIds.includes(id)) body.accountOverrides[id] = saved;
        }
      } else if (!isCreating || Object.keys(enabledOverrides).length > 0) {
        body.accountOverrides = enabledOverrides;
      }
      if (!isCreating || thread.length > 0) body.thread = thread;

      if (!isRetry) {
        body.repost = { enabled: repostSettings.enabled, delayHours: normalizeDelayHours(repostSettings.delayHours) };
      }

      if (firstCommentFeatureEnabled) {
        body.firstComment = {
          enabled: firstComment.enabled,
          text: firstComment.text.trim(),
          delayMinutes: normalizeFirstCommentDelayMinutes(firstComment.delayMinutes),
        };
      }

      if (isCreating) {
        if (hasFeature("BIGBANG") && existingPost.status === "published") body.recycledFromId = existingPost.id;
        if (quotePostId) {
          body.quotePostId = quotePostId;
        }
      } else if (quotePostId !== (existingPost.quotePostId ?? null)) {
        body.quotePostId = quotePostId;
      }

      if (linkUtmEnabled) {
        body.utm = normalizeLinkUtm(linkUtm);
      }

      // Submit using mutation
      const data = await submitPostMutation.mutateAsync({
        body,
        mode: isCreating ? "create" : "edit",
        postId: isCreating ? undefined : existingPost.id,
        onPostingResult:
          postingMode === "now"
            ? (result) => {
                setPostingResults((current) => mergePostingProgressResult(current, result));
              }
            : undefined,
      });

      // The saved post changes which slots are occupied, so cached next-slot suggestions are stale.
      if (scheduling.enabled) void queryClient.invalidateQueries({ queryKey: ["posting-slots"] });
      // If posting now and we have posting results, show the modal
      setReceipt(data.post);
      setSubmittedPostId(data.post?.id);
      if (data.post?.id) {
        clearRecoveryDraft();
        if (isDuplicate) {
          resetDraft();
          setSubmitAttempted(false);
        }
        markSaved();
      }

      if (postingMode === "now" && data.post?.status === "scheduled") {
        toast.info(copy("Your post is saved. Another attempt is scheduled automatically."));
        router.push("/?tab=scheduled");
      } else if (postingMode === "now" && data.postingResults && Array.isArray(data.postingResults)) {
        const completedResults = data.postingResults;
        setPostingResults((current) => mergePostingProgressResults(current, completedResults));

        // Check if all posts succeeded
        const allSucceeded = completedResults.every((result) => result.success);
        setPostingSucceeded(allSucceeded);

        setShowPostLinksModal(true);
        // Navigation will happen when modal closes (see onOpenChange below)
        // If failed, user can close modal and retry
      } else {
        if (postingMode === "draft") toast.success(copy("Draft saved"));
        else toast.success(scheduledMessage(data.post?.scheduledFor, copy, locale));
        router.push(postingMode === "draft" ? "/?tab=drafts" : "/?tab=scheduled");
      }
    } catch (error) {
      if (postingMode !== "now") setSaveFailure(copy("Changes were not saved. Your edits are still here."));
      const errorMessage =
        error instanceof Error
          ? error.message
          : isRetry
            ? copy("Failed to retry post.")
            : mode === "edit"
              ? copy("Failed to edit post.")
              : copy("Failed to duplicate post.");
      if (postingMode === "schedule" && isScheduledTimeError(error)) {
        setScheduleError(errorMessage);
      }
      const requestRejected = postingMode === "now" && !postingOutcomeUncertain(error);
      if (postingMode === "now") {
        setOutcomeUncertain(!requestRejected);
        setPostingSucceeded(false);
        if (requestRejected) {
          setPostingRequestError(errorMessage);
          setPostingResults((current) => current.filter((result) => result.success !== undefined));
        } else {
          setPostingResults((current) => failPendingPostingResults(current, errorMessage, true));
        }
      }
      logClientError(error, `Failed to ${isRetry ? "retry" : mode} post`, {
        postId: existingPost.id,
        postingMode,
        accountCount: selectedAccountIds.length,
      });
      if (!requestRejected) toast.error(errorMessage);
    }
  };

  // Duplicate and retry create a new post, so they always charge the trial.
  // A plain edit only charges when it takes the post out of draft state —
  // an already scheduled post was charged when it was created.
  const trialAllowance = useTrialPostAllowance({
    platforms: selectedAccounts.map((account) => account.platform),
    threadSegments: longestThreadLength(selectedAccountIds, thread, enabledOverrides),
    isDraft: postingMode === "draft" || (!isCreating && existingPost.status !== "draft"),
  });

  const scheduledForPreview = useMemo(
    () => getDraftScheduledFor(postingMode, scheduledDate, scheduledTime),
    [postingMode, scheduledDate, scheduledTime],
  );

  const hasStaggeredTimeErrors =
    postingMode === "schedule" &&
    scheduling.enabled &&
    Object.keys(
      staggeredScheduleErrors({
        accounts: selectedAccounts,
        perPlatform: scheduling.perPlatform,
        platformTimes: scheduling.platformTimes,
        scheduledDate,
        scheduledTime,
        lockedAccountIds: scheduling.lockedAccountIds,
      }),
    ).length > 0;

  const isFormValid =
    !(postingMode === "schedule" && !isRetry && repeat.invalid(scheduledDate, scheduledTime)) &&
    !hasStaggeredTimeErrors &&
    selectedAccountIds.length > 0 &&
    !accountsLoading &&
    selectedAccounts.length === selectedAccountIds.length &&
    (postingMode === "draft" ? !draftImageFittingRequired : (validation?.summary.isValid ?? false)) &&
    (postingMode !== "draft" || !imageFittingEnabled || !shouldPreflightImages || !validationLoading) &&
    (postingMode === "draft" || !validationLoading) &&
    (!tiktokConsentRequired || tiktokConsent) &&
    !trialAllowance.blocked &&
    (postingMode !== "schedule" || (!!scheduledForPreview && !scheduleError));
  const previewShown = tagPostContent({ message, thread, accountOverrides }, campaign);

  return (
    <ComposerColumns>
      <form
        onSubmit={(event) => {
          setSaveFailure(null);
          setSubmitAttempted(true);
          void handleSubmit(event);
        }}
        className="space-y-6">
        {saveFailure && (
          <p role="alert" className="rounded-lg border border-destructive/50 bg-destructive/10 p-3 text-sm">
            {saveFailure}{" "}
            {!isCreating && (
              <span className="block">
                {copy("Last confirmed status")} ·{" "}
                {existingPost.status === "draft"
                  ? copy("Draft")
                  : existingPost.status === "scheduled"
                    ? copy("Scheduled")
                    : copy("Failed")}
              </span>
            )}
          </p>
        )}
        {quotePostId ? (
          <QuotePostCard
            sourcePost={quotePost}
            isLoading={quotePostLoading}
            isError={quotePostError}
            selectedPlatforms={selectedAccounts.map((account) => account.platform)}
            missingPlatforms={quotePost ? platformsMissingQuoteSource(quotePost, selectedAccounts, accounts) : []}
            onRemove={() => setQuotePostId(null)}
          />
        ) : null}

        <AccountSelector
          selectedAccountIds={selectedAccountIds}
          onSelectionChange={setSelectedAccountIds}
          title={copy("Post to")}
          showAdvancedButton
          getAdvancedHref={(accountId) => `${formPath}/advanced/${accountId}`}
          layout="row"
        />

        <div className="space-y-4">
          <PostContentEditor
            id="message"
            message={message}
            onMessageChange={setMessage}
            media={media}
            onMediaChange={setMedia}
            onScheduleVideo={() => setPostingMode("schedule")}
            maxTextLength={maxTextLength}
            charCounter={charCounter}
            uploadProps={{ pdfEnabled: bigBangEnabled, allowPdf }}
            thread={{
              segments: thread,
              split: {
                platforms: selectedAccounts
                  .filter((account) => !enabledOverrides[account.id])
                  .map((account) => account.platform),
                campaign,
                setReplies: setSplitReplies,
              },
              onAdd: addThreadSegment,
              onRemove: removeThreadSegment,
              onMessageChange: updateThreadSegmentMessage,
              onMediaChange: updateThreadSegmentMedia,
              maxThreadSegments: trialAllowance.maxThreadSegments,
            }}
          />

          {/* Validation Feedback */}
          {/* Validation loading is shown in the submit button to avoid layout shift */}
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
                if (fitted.thread) setThread(fitted.thread);
                setShowImageFit(false);
                setServerValidation(null);
              }}
            />
          )}
          {validationError && (
            <Alert variant="destructive">
              <AlertCircle />
              <AlertTitle>{copy("Validation failed")}</AlertTitle>
              <AlertDescription>
                <p>{validationError}</p>
              </AlertDescription>
            </Alert>
          )}
          <ComposerValidation
            errors={validation?.summary.errors ?? []}
            warnings={validation?.summary.warnings ?? []}
            accounts={validation?.accounts}
            onFitImages={canOfferImageFitting ? () => setShowImageFit(true) : undefined}
          />
        </div>

        <VideoPlacement
          accounts={selectedAccounts}
          media={media}
          overrides={enabledOverrides}
          options={accountOptions}
          onChange={setAccountOptions}
          disabled={isRetry}
          instagramPublishing={bigBangEnabled}
        />

        <YouTubeVisibility
          accounts={selectedAccounts}
          options={accountOptions}
          onChange={setAccountOptions}
          disabled={isRetry}
        />

        {scheduling.enabled && <CategoryPicker value={scheduling.categoryId} onChange={scheduling.setCategoryId} />}

        <div className="space-y-4">
          <div>
            <Label className="text-sm font-medium">{copy("When to Post")}</Label>
          </div>
          <RadioGroup value={postingMode} onValueChange={(value) => setPostingMode(value as PostingMode)}>
            <div className="flex items-center space-x-2">
              <RadioGroupItem value="now" id="post-now" />
              <Label htmlFor="post-now" className="font-normal cursor-pointer">
                {copy("Post Now")}{" "}
              </Label>
            </div>
            <div className="flex items-center space-x-2">
              <RadioGroupItem value="schedule" id="post-schedule" />
              <Label htmlFor="post-schedule" className="font-normal cursor-pointer">
                {copy("Schedule for Later")}{" "}
              </Label>
            </div>
            <div className="flex items-center space-x-2">
              <RadioGroupItem value="draft" id="post-draft" />
              <Label htmlFor="post-draft" className="font-normal cursor-pointer">
                {copy("Save as Draft")}{" "}
              </Label>
            </div>
          </RadioGroup>
        </div>

        {postingMode === "schedule" && (
          <div className="space-y-2">
            <HelpLink path="/scheduling#timezones">{copy("Scheduling and timezone help")}</HelpLink>
            <SchedulePicker
              after={quotePost?.status === "scheduled" ? quotePost.scheduledFor : null}
              scheduledDate={scheduledDate}
              scheduledTime={scheduledTime}
              onScheduledDateChange={setScheduledDate}
              onScheduledTimeChange={setScheduledTime}
              excludePostId={existingPost.id}
              advanced={{ accounts: selectedAccounts, scheduling }}
            />
            {repeats ? (
              <p className="text-sm text-muted-foreground">
                {copy("This is one of {{count, number}} scheduled repeats. The others keep their times.", {
                  count: series.total,
                })}
              </p>
            ) : (
              !isRetry && repeat.picker(scheduledDate, scheduledTime)
            )}
            {scheduleError ? (
              <p role="alert" className="text-sm text-destructive">
                {scheduleError}
              </p>
            ) : null}
          </div>
        )}

        <ComposerPlatformOptions
          accounts={selectedAccounts}
          accountOptions={accountOptions}
          linkUtm={linkUtmEnabled ? { value: linkUtm, onChange: setLinkUtm } : undefined}
          firstComment={firstCommentFeatureEnabled ? { value: firstComment, onChange: setFirstComment } : undefined}
          repost={
            isRetry ? undefined : { value: repostSettings, onChange: setRepostSettings, always: repostSettings.enabled }
          }
          tiktok={
            hasSelectedTikTok ? (
              <TikTokSettings
                accounts={selectedTikTokAccounts}
                accountOptions={accountOptions}
                onAccountOptionsChange={setAccountOptions}
                consent={
                  tiktokConsentRequired
                    ? { id: "tiktok-consent-edit", checked: tiktokConsent, onCheckedChange: setTikTokConsent }
                    : undefined
                }
              />
            ) : null
          }
        />

        <TrialLimitNotice allowance={trialAllowance} />

        <DestinationSummary
          accounts={selectedAccounts}
          validation={validation}
          checking={validationLoading}
          failed={!!validationError}
          options={accountOptions}
          overrides={enabledOverrides}
          draft={postingMode === "draft"}
          saved={JSON.stringify(existingPost.accountOverrides ?? {}) === JSON.stringify(enabledOverrides)}
          advancedHref={(id) => `${formPath}/advanced/${id}`}
        />
        <ComposerSubmitNotice
          accounts={selectedAccounts}
          validation={validation}
          showErrors={submitAttempted}
          failure={validationError}
          draft={postingMode === "draft"}
          reconnectHref={(accountId) => reconnectHref(accountId, formPath)}
          onReconnect={() => saveRecoveryDraft(formPath, selectedAccountIds)}
          onRemove={(accountId) => setSelectedAccountIds(selectedAccountIds.filter((id) => id !== accountId))}
        />
        {/* Submit Button */}
        <div className="flex flex-wrap gap-x-4 gap-y-2 pt-4">
          <Button
            type="button"
            variant="outline"
            onClick={() => leaveGuard(() => router.push(`/posts/${existingPost.id}`))}
            className="flex-1">
            {copy("Cancel")}{" "}
          </Button>
          <Button type="submit" disabled={!isFormValid || submitPostMutation.isPending} className="flex-1">
            {submitPostMutation.isPending
              ? postingMode === "now"
                ? copy("Posting...")
                : postingMode === "draft"
                  ? copy("Saving...")
                  : isRetry
                    ? copy("Scheduling...")
                    : mode === "edit"
                      ? copy("Updating...")
                      : copy("Scheduling...")
              : postingMode === "draft"
                ? copy("Save Draft")
                : validationLoading
                  ? copy("Validating...")
                  : postingMode === "now"
                    ? copy("Post Now")
                    : isRetry
                      ? copy("Schedule Post")
                      : mode === "edit"
                        ? copy("Update Post")
                        : copy("Schedule Post")}
          </Button>
        </div>
      </form>

      <div className="lg:sticky lg:top-24 self-start">
        <PlatformPostPreview
          message={previewShown.message ?? ""}
          media={media}
          selectedAccounts={selectedAccounts}
          accountOptions={accountOptions}
          accountOverrides={previewShown.accountOverrides ?? accountOverrides}
          thread={previewShown.thread ?? thread}
          previewDate={scheduledForPreview}
          quote={{ post: quotePostId ? quotePost : undefined, accounts }}
          platformTimes={
            postingMode === "schedule" && scheduling.perPlatform && canStaggerPlatforms(selectedAccounts)
              ? scheduling.platformTimes
              : undefined
          }
          pdfPreviewEnabled={bigBangEnabled}
        />
      </div>

      <PostLinksModal
        receipt={receipt}
        accountOptions={accountOptions}
        open={showPostLinksModal}
        posting={submitPostMutation.isPending}
        requestError={postingRequestError}
        outcomeUncertain={outcomeUncertain}
        onOpenChange={(open) => {
          setShowPostLinksModal(open);
          // Navigate when modal is closed
          if (!open && postingSucceeded) {
            router.push("/?tab=past");
          } else if (!open && isDuplicate && submittedPostId) router.push(`/posts/${submittedPostId}`);
          // Existing post edits keep their current content for a deliberate retry.
        }}
        postId={submittedPostId ?? (isDuplicate ? undefined : existingPost.id)}
        onEditFailed={isDuplicate && submittedPostId ? undefined : setSelectedAccountIds}
        onRecover={(returnTo, accountIds) => (submittedPostId ? true : saveRecoveryDraft(returnTo, accountIds))}
        results={postingResults}
      />
    </ComposerColumns>
  );
}
