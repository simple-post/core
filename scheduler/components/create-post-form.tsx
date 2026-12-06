"use client";

import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useRouter, useSearchParams } from "next/navigation";

import { Feature } from "@prisma/client";
import { canFitImageIssue } from "@simple-post/sdk/image-fit";
import { REPOST_CAPABLE_PLATFORMS } from "@simple-post/sdk/platform-names";
import { format } from "date-fns";
import { AlertTriangle, Info, Repeat2, Trash2 } from "lucide-react";
import { toast } from "sonner";

import {
  TrialExpiryScheduleWarningNotice,
  TrialLimitNotice,
  useTrialPostAllowance,
} from "@/components/billing/trial-post-allowance";
import { HelpLink } from "@/components/help-link";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { UiCopy } from "@/components/ui-copy";
import { VideoPlacement } from "@/features/platform-options/video-placement";
import { PlatformPostPreview } from "@/features/platform-preview";
import { useAccounts } from "@/hooks/use-accounts";
import { useFeatures } from "@/hooks/use-features";
import { useSubmitPost } from "@/hooks/use-mutations";
import { usePost } from "@/hooks/use-posts";
import { useRepostSettings } from "@/hooks/use-repost-settings";
import { useSession } from "@/lib/auth/auth-client";
import { getAccountDisplayName } from "@/lib/config";
import { scheduledTimeMessage } from "@/lib/i18n/scheduled-time-display";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { logClientError } from "@/lib/logger/client";
import { getMainFieldCharCounterState, getMaxTextLength } from "@/lib/message-length-ui";
import { preferredPostAccountIds, rememberPostAccountIds } from "@/lib/posting/account-selection";
import {
  failPendingPostingResults,
  postingOutcomeUncertain,
  mergePostingProgressResult,
  mergePostingProgressResults,
} from "@/lib/posting/progress-client";
import type { PostingProgressResult } from "@/lib/posting/progress-client";
import { longestThreadLength } from "@/lib/posting/thread-length";
import { parseSlotOccurrenceKey } from "@/lib/posting-slots/occurrences";
import { isScheduledTimeError, isTrialSubmissionError } from "@/lib/utils/api-response-error";
import { hasImageContent } from "@/lib/validation/image-content";
import { validatePostForResolvedAccounts } from "@/lib/validation/post-validation";
import type { ValidationResultByPlatform } from "@/lib/validation/post-validation";
import {
  getDraftScheduledFor,
  getLocalScheduledDateTimeError,
  parseLocalScheduledDateTime,
} from "@/lib/validations/scheduled-time";
import type { AccountOptionsMap, AccountOverridesMap, MediaFile, PostingMode, ThreadSegment } from "@/types";

import { AccountSelector } from "./account-selector";
import { ComposerColumns } from "./composer-columns";
import { ImageFitReview } from "./image-fit-review";
import { PostContentEditor } from "./post-content-editor";
import { usePostDraft } from "./post-draft-context";
import { PostLinksModal } from "./post-links-modal";
import { QuotePostCard } from "./quote-post-card";
import { SchedulePicker } from "./schedule-picker";
import { TikTokSettings } from "./tiktok-settings";
import { ValidationIssueList } from "./validation-issue-list";

type ValidationResponse = ValidationResultByPlatform;

const REPOST_CAPABLE_PLATFORM_IDS = new Set<string>([...REPOST_CAPABLE_PLATFORMS, "twitter"]);

function normalizeDelayHours(value: number) {
  if (!Number.isFinite(value)) return 12;
  return Math.min(720, Math.max(1, Math.round(value)));
}

export function CreatePostForm() {
  const { copy } = useUiCopy();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { data: session } = useSession();
  const userId = session?.user.id;
  const submitPostMutation = useSubmitPost();
  const { hasFeature } = useFeatures();
  const imageFittingEnabled = hasFeature(Feature.IMAGE_FITTING);
  const { data: accounts = [], isLoading: accountsLoading } = useAccounts();
  const { data: defaultRepostSettings } = useRepostSettings();

  const {
    message,
    media,
    selectedAccountIds,
    postingMode,
    scheduledDate,
    scheduledTime,
    accountOptions,
    accountOverrides,
    repostSettings,
    thread,
    quotePostId,
    hasDraftContent,
    isHydrated,
    storageError,
    setMessage,
    setMedia,
    setAccountOptions,
    setAccountOverrideMedia,
    setAccountOverrideThread,
    setSelectedAccountIds,
    applyDefaultAccountIds,
    setRepostSettings,
    setQuotePostId,
    setPostingMode,
    setScheduledDate,
    setScheduledTime,
    addThreadSegment,
    removeThreadSegment,
    updateThreadSegmentMessage,
    updateThreadSegmentMedia,
    resetDraft,
    saveRecoveryDraft,
    clearRecoveryDraft,
  } = usePostDraft();
  const { data: quotePost, isLoading: quotePostLoading, isError: quotePostError } = usePost(quotePostId ?? "");

  const defaultRepostAppliedRef = useRef(false);
  const quoteAccountsAppliedRef = useRef<string | null>(null);
  const [showPostLinksModal, setShowPostLinksModal] = useState(false);
  const [outcomeUncertain, setOutcomeUncertain] = useState(false);
  const [submittedPostId, setSubmittedPostId] = useState<string | undefined>();
  const [postingResults, setPostingResults] = useState<PostingProgressResult[]>([]);
  const [postingSucceeded, setPostingSucceeded] = useState(false);
  const [serverValidation, setServerValidation] = useState<ValidationResponse | null>(null);
  const [showImageFit, setShowImageFit] = useState(false);
  const [validationLoading, setValidationLoading] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [tiktokConsent, setTikTokConsent] = useState(false);
  const [contentTouched, setContentTouched] = useState(false);
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [trialSubmissionError, setTrialSubmissionError] = useState<string | null>(null);

  const enabledOverrides = useMemo<AccountOverridesMap>(() => {
    if (selectedAccountIds.length === 0) {
      return {};
    }

    return selectedAccountIds.reduce((acc, accountId) => {
      const override = accountOverrides[accountId];
      if (override?.enabled) {
        acc[accountId] = {
          message: override.message,
          media: override.media,
          ...(override.thread ? { thread: override.thread } : {}),
        };
      }
      return acc;
    }, {} as AccountOverridesMap);
  }, [accountOverrides, selectedAccountIds]);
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
  const hasSelectedRepostCapableAccount = useMemo(
    () => selectedAccounts.some((account) => REPOST_CAPABLE_PLATFORM_IDS.has(account.platform.toLowerCase())),
    [selectedAccounts],
  );
  const hasSelectedTikTok = selectedTikTokAccounts.length > 0;
  const tiktokConsentRequired = hasSelectedTikTok && postingMode !== "draft";

  useEffect(() => {
    if (!tiktokConsentRequired) {
      setTikTokConsent(false);
    }
  }, [tiktokConsentRequired]);

  // Calendar click-through: /schedule?slot=YYYY-MM-DDTHH:mm preselects
  // schedule mode at that slot's time. Applied only after the stored draft
  // hydrates, so hydration doesn't overwrite it.
  const slotParam = searchParams.get("slot");
  const quotePostParam = searchParams.get("quotePostId");
  const isImportOrRecovery = searchParams.has("preview") || searchParams.has("resumeDraft");

  useEffect(() => {
    if (!userId || !isHydrated || accountsLoading || isImportOrRecovery || quotePostParam || quotePostId) return;
    const defaults = preferredPostAccountIds(accounts, userId);
    if (defaults?.length) applyDefaultAccountIds(defaults);
  }, [
    accounts,
    accountsLoading,
    applyDefaultAccountIds,
    isHydrated,
    isImportOrRecovery,
    quotePostId,
    quotePostParam,
    userId,
  ]);

  useEffect(() => {
    if (!isHydrated || !quotePostParam) return;
    router.replace("/schedule", { scroll: false });
    setQuotePostId(quotePostParam);
  }, [isHydrated, quotePostParam, router, setQuotePostId]);

  useEffect(() => {
    if (accountsLoading || !quotePost || quoteAccountsAppliedRef.current === quotePost.id) return;
    quoteAccountsAppliedRef.current = quotePost.id;

    if (selectedAccountIds.length === 0) {
      const availableIds = new Set(accounts.map((account) => account.id));
      setSelectedAccountIds(quotePost.accountIds.filter((accountId) => availableIds.has(accountId)));
    }

    if (quotePost.status === "scheduled" && quotePost.scheduledFor && postingMode === "now") {
      const quoteTime = new Date(quotePost.scheduledFor.getTime() + 60_000);
      setPostingMode("schedule");
      setScheduledDate(format(quoteTime, "yyyy-MM-dd"));
      setScheduledTime(format(quoteTime, "HH:mm"));
    }
  }, [
    accounts,
    accountsLoading,
    postingMode,
    quotePost,
    selectedAccountIds.length,
    setPostingMode,
    setScheduledDate,
    setScheduledTime,
    setSelectedAccountIds,
  ]);

  useEffect(() => {
    if (!isHydrated || !slotParam) return;

    const slotDate = parseSlotOccurrenceKey(slotParam);
    router.replace("/schedule", { scroll: false });

    if (slotDate && slotDate > new Date()) {
      setPostingMode("schedule");
      setScheduledDate(format(slotDate, "yyyy-MM-dd"));
      setScheduledTime(format(slotDate, "HH:mm"));
    }
  }, [isHydrated, router, setPostingMode, setScheduledDate, setScheduledTime, slotParam]);

  useEffect(() => {
    setScheduleError(null);
  }, [postingMode, scheduledDate, scheduledTime]);

  // The rejection was about this particular set of accounts and thread length.
  useEffect(() => {
    setTrialSubmissionError(null);
  }, [postingMode, selectedAccountIds, thread.length]);

  useEffect(() => {
    if (defaultRepostAppliedRef.current || !defaultRepostSettings) {
      return;
    }

    if (!hasDraftContent) {
      setRepostSettings(defaultRepostSettings);
    }

    defaultRepostAppliedRef.current = true;
  }, [defaultRepostSettings, hasDraftContent, setRepostSettings]);

  const localValidation = useMemo<ValidationResponse | null>(() => {
    if (selectedAccountIds.length === 0 || selectedAccounts.length !== selectedAccountIds.length) {
      return null;
    }

    return validatePostForResolvedAccounts({
      message,
      media,
      accounts: selectedAccounts,
      accountOptions,
      accountOverrides: enabledOverrides,
      thread: thread.length > 0 ? thread : undefined,
    });
  }, [accountOptions, enabledOverrides, media, message, selectedAccountIds, selectedAccounts, thread]);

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
    [accountOptions, enabledOverrides, media, message, selectedAccountIds, thread, copy],
  );

  // Local validation cannot decode remote image bytes, so it cannot know the
  // real format or dimensions. Debounce the authoritative server preflight as
  // the post changes, before the user can schedule an invalid image.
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
        message,
        maxTextLength,
        validationResults: validation?.results ?? [],
        requireXCommonContent: true,
      }),
    [maxTextLength, message, validation?.results],
  );

  const hasComposedContent = useMemo(
    () =>
      message.trim().length > 0 ||
      media.length > 0 ||
      thread.some((segment) => segment.message.trim().length > 0 || (segment.media?.length ?? 0) > 0) ||
      Object.values(enabledOverrides).some(
        (override) =>
          (override.message ?? "").trim().length > 0 ||
          (override.media?.length ?? 0) > 0 ||
          (override.thread ?? []).some((segment) => segment.message.trim().length > 0),
      ),
    [enabledOverrides, media.length, message, thread],
  );
  const shouldShowValidationFeedback =
    (postingMode !== "draft" || (imageFittingEnabled && shouldPreflightImages)) &&
    (submitAttempted || contentTouched || hasComposedContent);
  const visibleValidationErrors = shouldShowValidationFeedback
    ? (validation?.summary.errors ?? []).filter((issue) => postingMode !== "draft" || canFitImageIssue(issue))
    : [];
  const visibleValidationWarnings = shouldShowValidationFeedback
    ? (validation?.summary.warnings ?? []).filter((issue) => postingMode !== "draft" || canFitImageIssue(issue))
    : [];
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
      if (nextMedia.length > 0 || media.length > 0) {
        setContentTouched(true);
      }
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
      if (nextMedia.length > 0 || (thread[index]?.media?.length ?? 0) > 0) {
        setContentTouched(true);
      }
      updateThreadSegmentMedia(index, nextMedia);
    },
    [thread, updateThreadSegmentMedia],
  );

  const resetDraftToDefaults = useCallback(() => {
    resetDraft();
    if (defaultRepostSettings) {
      setRepostSettings(defaultRepostSettings);
      defaultRepostAppliedRef.current = true;
    } else {
      defaultRepostAppliedRef.current = false;
    }
  }, [defaultRepostSettings, resetDraft, setRepostSettings]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmittedPostId(undefined);
    setOutcomeUncertain(false);
    setSubmitAttempted(true);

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
      setPostingResults(
        selectedAccounts.map((account) => ({
          accountId: account.id,
          platform: account.platform,
          accountName: getAccountDisplayName(account),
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

      const body: {
        message: string;
        accountIds: string[];
        postingMode: PostingMode;
        scheduledFor?: string;
        accountOptions?: AccountOptionsMap;
        accountOverrides?: AccountOverridesMap;
        repost?: {
          enabled: boolean;
          delayHours: number;
        };
        media: MediaFile[];
        thread?: ThreadSegment[];
        quotePostId?: string;
      } = {
        message: message.trim(),
        accountIds: selectedAccountIds,
        postingMode,
        media,
      };

      body.repost = {
        enabled: repostSettings.enabled,
        delayHours: normalizeDelayHours(repostSettings.delayHours),
      };

      if (postingMode === "schedule") {
        const scheduledFor = parseLocalScheduledDateTime(scheduledDate, scheduledTime);
        if (!scheduledFor) {
          setScheduleError(copy("Choose a valid date and time before scheduling this post."));
          return;
        }
        body.scheduledFor = scheduledFor.toISOString();
      }

      const filteredAccountOptions = selectedAccountIds.reduce((acc, accountId) => {
        const options = accountOptions[accountId];
        if (options) {
          acc[accountId] = options;
        }
        return acc;
      }, {} as AccountOptionsMap);

      if (Object.keys(filteredAccountOptions).length > 0) {
        body.accountOptions = filteredAccountOptions;
      }

      if (Object.keys(enabledOverrides).length > 0) {
        body.accountOverrides = enabledOverrides;
      }

      if (thread.length > 0) {
        body.thread = thread;
      }

      if (quotePostId) {
        body.quotePostId = quotePostId;
      }

      const data = await submitPostMutation.mutateAsync({
        body,
        mode: "create",
        onPostingResult:
          postingMode === "now"
            ? (result) => {
                setPostingResults((current) => mergePostingProgressResult(current, result));
              }
            : undefined,
      });

      if (userId) rememberPostAccountIds(selectedAccountIds, userId);
      setSubmittedPostId(data.post?.id);
      if (data.post?.id) clearRecoveryDraft();

      if (postingMode === "now" && data.post?.status === "scheduled") {
        toast.info(copy("Your post is saved. Another attempt is scheduled automatically."));
        resetDraftToDefaults();
        router.push("/?tab=scheduled");
      } else if (postingMode === "now" && data.postingResults && Array.isArray(data.postingResults)) {
        const completedResults = data.postingResults;
        setPostingResults((current) => mergePostingProgressResults(current, completedResults));

        const allSucceeded = completedResults.every((result) => result.success);
        setPostingSucceeded(allSucceeded);
        if (allSucceeded || data.post?.id) {
          resetDraftToDefaults();
        }

        setShowPostLinksModal(true);
      } else if (postingMode === "draft") {
        resetDraftToDefaults();
        router.push("/?tab=drafts");
      } else {
        for (const warning of data.warnings ?? []) toast.warning(warning.message);
        resetDraftToDefaults();
        router.push("/?tab=scheduled");
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : copy("Failed to create post. Please try again.");
      if (postingMode === "schedule" && isScheduledTimeError(error)) {
        setScheduleError(errorMessage);
      }
      // The client-side projection can be stale (another tab, or an agent
      // posting over MCP). Keep the server's verdict on screen rather than only
      // in a toast that disappears.
      if (isTrialSubmissionError(error)) {
        setTrialSubmissionError(errorMessage);
      }
      if (postingMode === "now") {
        setOutcomeUncertain(postingOutcomeUncertain(error));
        setPostingSucceeded(false);
        setPostingResults((current) =>
          failPendingPostingResults(current, errorMessage, postingOutcomeUncertain(error)),
        );
      }
      logClientError(error, "Failed to create post", { postingMode, accountCount: selectedAccountIds.length });
      toast.error(errorMessage);
    }
  };

  const trialAllowance = useTrialPostAllowance({
    platforms: selectedAccounts.map((account) => account.platform),
    threadSegments: longestThreadLength(selectedAccountIds, thread, enabledOverrides),
    isDraft: postingMode === "draft",
  });
  const scheduledForPreview = useMemo(
    () => getDraftScheduledFor(postingMode, scheduledDate, scheduledTime),
    [postingMode, scheduledDate, scheduledTime],
  );

  const isFormValid =
    selectedAccountIds.length > 0 &&
    !accountsLoading &&
    selectedAccounts.length === selectedAccountIds.length &&
    (postingMode === "draft" ? !draftImageFittingRequired : (validation?.summary.isValid ?? false)) &&
    (postingMode !== "draft" || !imageFittingEnabled || !shouldPreflightImages || !validationLoading) &&
    (postingMode === "draft" || !validationLoading) &&
    (!tiktokConsentRequired || tiktokConsent) &&
    !trialAllowance.blocked &&
    (postingMode !== "schedule" || (scheduledDate && scheduledTime && !scheduleError));

  return (
    <ComposerColumns>
      <form onSubmit={handleSubmit} className="space-y-6">
        <div className="flex justify-end">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={!hasDraftContent}
            className="h-8 gap-1.5 px-2 text-xs text-muted-foreground"
            onClick={() => {
              setContentTouched(false);
              setSubmitAttempted(false);
              resetDraftToDefaults();
              toast.success(copy("Draft cleared"));
            }}>
            <UiCopy source="<part1></part1>Clear all" components={{ part1: <Trash2 className="h-3.5 w-3.5" /> }} />
          </Button>
        </div>

        {quotePostId ? (
          <QuotePostCard
            sourcePost={quotePost}
            isLoading={quotePostLoading}
            isError={quotePostError}
            selectedPlatforms={selectedAccounts.map((account) => account.platform)}
            onRemove={() => setQuotePostId(null)}
          />
        ) : null}

        <AccountSelector
          selectedAccountIds={selectedAccountIds}
          onSelectionChange={(ids) => {
            setSelectedAccountIds(ids);
            if (userId) rememberPostAccountIds(ids, userId);
          }}
          title={copy("Post to")}
          showAdvancedButton
          getAdvancedHref={(accountId) => `/schedule/advanced/${accountId}`}
          layout="row"
        />

        <div className="space-y-4">
          <PostContentEditor
            id="message"
            message={message}
            onMessageChange={handleMessageChange}
            media={media}
            onMediaChange={handleMediaChange}
            maxTextLength={maxTextLength}
            charCounter={charCounter}
            onPasteMedia={() => setContentTouched(true)}
            thread={{
              segments: thread,
              onAdd: handleAddThreadSegment,
              onRemove: handleRemoveThreadSegment,
              onMessageChange: handleThreadSegmentMessageChange,
              onMediaChange: handleThreadSegmentMediaChange,
              maxThreadSegments: trialAllowance.maxThreadSegments,
            }}
          />
        </div>

        <VideoPlacement
          accounts={selectedAccounts}
          media={media}
          overrides={enabledOverrides}
          options={accountOptions}
          onChange={setAccountOptions}
        />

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
              scheduledDate={scheduledDate}
              scheduledTime={scheduledTime}
              onScheduledDateChange={setScheduledDate}
              onScheduledTimeChange={setScheduledTime}
            />
            <TrialExpiryScheduleWarningNotice scheduledFor={scheduledForPreview} />
            {scheduleError ? (
              <p role="alert" className="text-sm text-destructive">
                {scheduleError}
              </p>
            ) : null}
          </div>
        )}

        {hasSelectedRepostCapableAccount ? (
          <div className="grid grid-cols-3 items-center gap-2 rounded-lg border border-border bg-card px-3 py-2">
            <div className="flex items-center gap-2">
              <Repeat2 className="h-4 w-4 shrink-0 text-primary" />
              <Label htmlFor="auto-repost-create" className="text-sm font-medium">
                {copy("Auto-repost")}{" "}
              </Label>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label={copy("About auto-repost")}
                    className="text-muted-foreground transition-colors hover:text-foreground">
                    <Info className="h-3.5 w-3.5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent>{copy("Default from settings")}</TooltipContent>
              </Tooltip>
            </div>

            <div className="flex items-center justify-center gap-1.5">
              {repostSettings.enabled ? (
                <>
                  <UiCopy
                    source="Delay in hours: <part1></part1>"
                    components={{
                      part1: (
                        <NumberInput
                          id="auto-repost-delay-hours"
                          min={1}
                          max={720}
                          value={repostSettings.delayHours}
                          onChange={(value) => setRepostSettings({ ...repostSettings, delayHours: value })}
                          className="h-7 w-14 px-2"
                        />
                      ),
                    }}
                  />
                </>
              ) : null}
            </div>

            <div className="flex justify-end">
              <Switch
                id="auto-repost-create"
                checked={repostSettings.enabled}
                onCheckedChange={(checked) => setRepostSettings({ ...repostSettings, enabled: checked })}
              />
            </div>
          </div>
        ) : null}

        {hasSelectedTikTok ? (
          <TikTokSettings
            accounts={selectedTikTokAccounts}
            accountOptions={accountOptions}
            onAccountOptionsChange={setAccountOptions}
            consent={
              tiktokConsentRequired
                ? { id: "tiktok-consent-create", checked: tiktokConsent, onCheckedChange: setTikTokConsent }
                : undefined
            }
          />
        ) : null}

        <div className="flex gap-4 pt-4">
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              router.push("/");
            }}
            className="flex-1">
            {copy("Cancel")}{" "}
          </Button>
          <Button type="submit" disabled={!isFormValid || submitPostMutation.isPending} className="flex-1">
            {submitPostMutation.isPending
              ? postingMode === "now"
                ? copy("Posting...")
                : postingMode === "draft"
                  ? copy("Saving...")
                  : copy("Scheduling...")
              : postingMode === "draft"
                ? copy("Save Draft")
                : validationLoading
                  ? copy("Validating...")
                  : postingMode === "now"
                    ? copy("Post Now")
                    : copy("Schedule Post")}
          </Button>
        </div>
      </form>

      <div className="lg:sticky lg:top-24 self-start space-y-4">
        {/* Status Messages */}
        <div className="space-y-3">
          {storageError && (
            <div className="p-3 rounded-lg border border-destructive/30 bg-destructive/10 text-sm">
              <div className="flex items-center gap-1.5 text-destructive">
                <AlertTriangle className="h-3.5 w-3.5" />
                <p className="font-medium">{copy("Draft is not being saved")}</p>
              </div>
              <p className="mt-1 text-muted-foreground">{storageError}</p>
            </div>
          )}

          {selectedAccountIds.length === 0 && (
            <div className="p-3 rounded-lg border border-border bg-card text-sm text-muted-foreground">
              {copy("Select at least one account to publish your content.")}{" "}
            </div>
          )}

          <TrialLimitNotice allowance={trialAllowance} />

          {trialSubmissionError ? (
            <div className="p-3 rounded-lg border border-destructive/30 bg-destructive/10 text-sm">
              <div className="flex items-center gap-1.5 text-destructive">
                <AlertTriangle className="h-3.5 w-3.5" />
                <p className="font-medium">{copy("Free trial limit")}</p>
              </div>
              <p className="mt-1 text-muted-foreground">{trialSubmissionError}</p>
            </div>
          ) : null}

          {shouldShowValidationFeedback && validationError && (
            <div className="p-3 rounded-lg border border-destructive/30 bg-destructive/10 text-sm">
              <div className="flex items-center gap-1.5 text-destructive">
                <AlertTriangle className="h-3.5 w-3.5" />
                <p className="font-medium">{copy("Something went wrong")}</p>
              </div>
              <p className="mt-1 text-muted-foreground">{validationError}</p>
            </div>
          )}

          {imageFittingEnabled && showImageFit && (
            <ImageFitReview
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

          {visibleValidationErrors.length > 0 ? (
            <div className="p-3 rounded-lg border border-destructive/30 bg-destructive/10 text-sm space-y-1">
              <div className="flex items-center gap-1.5 text-destructive">
                <AlertTriangle className="h-3.5 w-3.5" />
                <p className="font-medium">{copy("Before you can post")}</p>
              </div>
              {canOfferImageFitting && (
                <Button type="button" variant="outline" size="sm" onClick={() => setShowImageFit(true)}>
                  {copy("Fit images…")}{" "}
                </Button>
              )}
              <ValidationIssueList issues={visibleValidationErrors} accounts={validation?.accounts} className="pt-1" />
            </div>
          ) : null}

          {visibleValidationWarnings.length > 0 ? (
            <div className="p-3 rounded-lg border border-border bg-card text-sm space-y-1">
              <div className="flex items-center gap-1.5 text-foreground">
                <Info className="h-3.5 w-3.5" />
                <p className="font-medium">{copy("Tips")}</p>
              </div>
              {canOfferImageFitting && visibleValidationErrors.length === 0 && (
                <Button type="button" variant="outline" size="sm" onClick={() => setShowImageFit(true)}>
                  {copy("Fit images…")}{" "}
                </Button>
              )}
              <ValidationIssueList
                issues={visibleValidationWarnings}
                accounts={validation?.accounts}
                className="pt-1"
              />
            </div>
          ) : null}
        </div>

        <PlatformPostPreview
          message={message}
          media={media}
          selectedAccounts={previewAccounts}
          accountOptions={accountOptions}
          accountOverrides={accountOverrides}
          thread={thread}
          previewDate={scheduledForPreview}
        />
      </div>

      <PostLinksModal
        open={showPostLinksModal}
        posting={submitPostMutation.isPending}
        outcomeUncertain={outcomeUncertain}
        onOpenChange={(open) => {
          setShowPostLinksModal(open);
          if (!open && postingSucceeded) router.push("/?tab=past");
          else if (!open && submittedPostId) router.push(`/posts/${submittedPostId}`);
        }}
        postId={submittedPostId}
        onEditFailed={submittedPostId ? undefined : setSelectedAccountIds}
        onRecover={(returnTo, accountIds) => (submittedPostId ? true : saveRecoveryDraft(returnTo, accountIds))}
        results={postingResults}
      />
    </ComposerColumns>
  );
}
