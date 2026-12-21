"use client";

import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useRouter, useSearchParams } from "next/navigation";

import { Feature } from "@prisma/client";
import { canFitImageIssue } from "@simple-post/sdk/image-fit";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { AlertTriangle } from "lucide-react";
import { toast } from "sonner";

import {
  TrialExpiryScheduleWarningNotice,
  TrialLimitNotice,
  useTrialPostAllowance,
} from "@/components/billing/trial-post-allowance";
import { CreatePostWebMcp } from "@/components/create-post-webmcp";
import { HelpLink } from "@/components/help-link";
import { PreviewImport } from "@/components/preview-import";
import { useRepeatSchedule } from "@/components/repeat-picker";
import { CategoryPicker } from "@/components/scheduling/category-picker";
import { useSchedulingState } from "@/components/scheduling/use-scheduling-state";
import {
  ComposerClearButton,
  ComposerDestinationNotice,
  ComposerHeading,
  PostComposer,
} from "@/components/visual/post-composer";
import { useFeatures } from "@/hooks/use-features";
import { useSubmitPost } from "@/hooks/use-mutations";
import { usePost } from "@/hooks/use-posts";
import { useRepostSettings } from "@/hooks/use-repost-settings";
import { useSession } from "@/lib/auth/auth-client";
import { getAccountDisplayName } from "@/lib/config";
import { rememberFeedbackMoment } from "@/lib/feedback/client";
import { scheduledTimeMessage } from "@/lib/i18n/scheduled-time-display";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { normalizeLinkUtm } from "@/lib/link-utm/schema";
import { logClientError } from "@/lib/logger/client";
import { preferredPostAccountIds, rememberPostAccountIds } from "@/lib/posting/account-selection";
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
import { parseSlotOccurrenceKey } from "@/lib/posting-slots/occurrences";
import { resolveScheduleTimes, staggeredScheduleErrors } from "@/lib/scheduling/per-platform-times";
import { accountIdsForPlatforms, parseSlotPrefill } from "@/lib/scheduling/slot-link";
import { webAccountOptions } from "@/lib/scheduling/web-options";
import { isScheduledTimeError, isTrialSubmissionError } from "@/lib/utils/api-response-error";
import {
  getDraftScheduledFor,
  getLocalScheduledDateTimeError,
  parseLocalScheduledDateTime,
} from "@/lib/validations/scheduled-time";
import type {
  SocialPost,
  AccountOptionsMap,
  AccountOverridesMap,
  MediaFile,
  PostingMode,
  ThreadSegment,
} from "@/types";

import { usePostDraft } from "./post-draft-context";
import { PostLinksModal } from "./post-links-modal";
import { QuotePostCard } from "./quote-post-card";
import { SchedulePicker } from "./schedule-picker";
import { useSharedComposer } from "./use-shared-composer";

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
  const queryClient = useQueryClient();
  const preferenceKey = ["composer-destinations", userId];
  const destinationPreferences = useQuery({
    queryKey: preferenceKey,
    enabled: !!userId,
    retry: false,
    queryFn: async (): Promise<{ defaultAccountIds: string[]; hasSavedDestinations: boolean }> => {
      const response = await fetch("/api/v1/publishing-preferences");
      if (!response.ok) throw new Error("Publishing preferences unavailable");
      return response.json();
    },
  });
  const preferenceWrites = useRef(Promise.resolve());
  function saveDestinationSelection(ids: string[]) {
    if (!userId) return;
    rememberPostAccountIds(ids, userId);
    preferenceWrites.current = preferenceWrites.current
      .catch(() => undefined)
      .then(async () => {
        const response = await fetch("/api/v1/publishing-preferences", {
          method: "PATCH",
          keepalive: true,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ defaultAccountIds: ids }),
        });
        if (response.ok) queryClient.setQueryData(preferenceKey, await response.json());
      })
      .catch(() => undefined);
  }

  const submitPostMutation = useSubmitPost();
  const repeat = useRepeatSchedule();
  const { data: defaultRepostSettings } = useRepostSettings();
  const scheduling = useSchedulingState();

  const {
    preview,
    message,
    media,
    selectedAccountIds,
    postingMode,
    scheduledDate,
    scheduledTime,
    accountOptions,
    repostSettings,
    linkUtm,
    firstComment,
    thread,
    quotePostId,
    hasDraftContent,
    isHydrated,
    storageError,
    setSelectedAccountIds,
    applyDefaultAccountIds,
    setRepostSettings,
    setQuotePostId,
    setPostingMode,
    setScheduledDate,
    setScheduledTime,
    resetDraft,
    saveRecoveryDraft,
    clearRecoveryDraft,
  } = usePostDraft();
  const { data: quotePost, isLoading: quotePostLoading, isError: quotePostError } = usePost(quotePostId ?? "");

  const defaultRepostAppliedRef = useRef(false);
  const quoteAccountsAppliedRef = useRef<string | null>(null);
  const [showPostLinksModal, setShowPostLinksModal] = useState(false);
  const [outcomeUncertain, setOutcomeUncertain] = useState(false);
  const [receipt, setReceipt] = useState<SocialPost>();
  const [submittedPostId, setSubmittedPostId] = useState<string | undefined>();
  const [postingResults, setPostingResults] = useState<PostingProgressResult[]>([]);
  const [postingSucceeded, setPostingSucceeded] = useState(false);
  const [submissionError, setSubmissionError] = useState<string>();
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [trialSubmissionError, setTrialSubmissionError] = useState<string | null>(null);

  const { hasFeature, isPending: featuresPending } = useFeatures();
  const composer = useSharedComposer({
    postingMode,
    requireTikTokConsent: postingMode !== "draft",
    tiktokConsentId: "tiktok-consent-create",
    advancedHref: (accountId) => `/schedule/advanced/${accountId}`,
    onSelectionChange: saveDestinationSelection,
    onScheduleVideo: () => setPostingMode("schedule"),
  });
  const {
    accounts,
    accountsLoading,
    selectedAccounts,
    enabledOverrides,
    imageFittingEnabled,
    firstCommentFeatureEnabled,
    shouldPreflightImages,
    runBackendValidation,
  } = composer;

  // Calendar click-through: /schedule?slot=YYYY-MM-DDTHH:mm preselects
  // schedule mode at that slot's time. Applied only after the stored draft
  // hydrates, so hydration doesn't overwrite it.
  const slotParam = searchParams.get("slot");
  // Advanced scheduling adds `category` and `accounts` (or `platforms`) to an account-specific marker.
  const hasSlotOptions =
    Boolean(slotParam) &&
    (searchParams.has("platforms") || searchParams.has("accounts") || searchParams.has("category"));
  const hasSlotPlatformsParam =
    hasSlotOptions &&
    (featuresPending || scheduling.enabled) &&
    (searchParams.has("platforms") || searchParams.has("accounts"));
  const [slotPlatforms, setSlotPlatforms] = useState<string[]>([]);
  const [slotAccountIds, setSlotAccountIds] = useState<string[]>([]);
  const setSchedulingCategory = scheduling.setCategoryId;
  const quotePostParam = searchParams.get("quotePostId");
  const isImportOrRecovery = searchParams.has("preview") || searchParams.has("resumeDraft");

  useEffect(() => {
    if (!userId || !isHydrated || accountsLoading || isImportOrRecovery || quotePostParam || quotePostId) return;
    // The slot link's platforms take precedence over the saved default destinations.
    if (hasSlotPlatformsParam || slotPlatforms.length > 0 || slotAccountIds.length > 0) return;
    if (destinationPreferences.isPending && accounts.length !== 1) return;
    const available = new Set(accounts.map((account) => account.id));
    const defaults =
      accounts.length === 1 || !destinationPreferences.data?.hasSavedDestinations
        ? preferredPostAccountIds(accounts, userId)
        : destinationPreferences.data.defaultAccountIds.filter((id) => available.has(id));
    if (defaults?.length) applyDefaultAccountIds(defaults);
  }, [
    accounts,
    accountsLoading,
    applyDefaultAccountIds,
    destinationPreferences.data,
    destinationPreferences.isPending,
    hasSlotPlatformsParam,
    isHydrated,
    isImportOrRecovery,
    quotePostId,
    quotePostParam,
    slotAccountIds.length,
    slotPlatforms.length,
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
    if (!isHydrated || !slotParam || (hasSlotOptions && featuresPending)) return;

    const slotDate = parseSlotOccurrenceKey(slotParam);
    const prefill = parseSlotPrefill((name) => searchParams.get(name));
    router.replace("/schedule", { scroll: false });

    if (slotDate && slotDate > new Date()) {
      setPostingMode("schedule");
      setScheduledDate(format(slotDate, "yyyy-MM-dd"));
      setScheduledTime(format(slotDate, "HH:mm"));
      // Open slots of a category or platform start the post in that category on those platforms.
      if (!scheduling.enabled) return;
      if (prefill.category) setSchedulingCategory(prefill.category);
      if (prefill.accountIds.length > 0) setSlotAccountIds(prefill.accountIds);
      else if (prefill.platforms.length > 0) setSlotPlatforms(prefill.platforms);
    }
  }, [
    isHydrated,
    router,
    searchParams,
    setSchedulingCategory,
    scheduling.enabled,
    hasSlotOptions,
    featuresPending,
    setPostingMode,
    setScheduledDate,
    setScheduledTime,
    slotParam,
  ]);

  useEffect(() => {
    if (slotAccountIds.length === 0 || accountsLoading || !isHydrated) return;
    if (selectedAccountIds.length === 0) {
      const available = new Set(accounts.map((account) => account.id));
      const ids = slotAccountIds.filter((id) => available.has(id));
      if (ids.length > 0) setSelectedAccountIds(ids);
    }
    setSlotAccountIds([]);
  }, [accounts, accountsLoading, isHydrated, selectedAccountIds.length, setSelectedAccountIds, slotAccountIds]);

  // Preselect the slot's platforms once the accounts are known, unless accounts are already selected.
  useEffect(() => {
    if (slotPlatforms.length === 0 || accountsLoading || !isHydrated) return;
    if (selectedAccountIds.length === 0) {
      const ids = accountIdsForPlatforms(accounts, slotPlatforms);
      if (ids.length > 0) setSelectedAccountIds(ids);
    }
    setSlotPlatforms([]);
  }, [accounts, accountsLoading, isHydrated, selectedAccountIds.length, setSelectedAccountIds, slotPlatforms]);

  useEffect(() => {
    setScheduleError(null);
  }, [postingMode, scheduledDate, scheduledTime, scheduling.platformTimes, scheduling.perPlatform]);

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
    setSubmissionError(undefined);
    setReceipt(undefined);
    setSubmittedPostId(undefined);
    setOutcomeUncertain(false);
    composer.setSubmitAttempted(true);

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

      const body: {
        message: string;
        accountIds: string[];
        postingMode: PostingMode;
        scheduledFor?: string;
        repeatDates?: string[];
        repeatRule?: StoredRepeatRule | null;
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
        quotePostId?: string;
        categoryId?: string;
        accountSchedules?: { accountId: string; scheduledFor: string }[];
        utm?: ReturnType<typeof normalizeLinkUtm>;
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

      if (firstCommentFeatureEnabled && (firstComment.enabled || firstComment.text.trim().length > 0)) {
        body.firstComment = {
          enabled: firstComment.enabled,
          text: firstComment.text.trim(),
          delayMinutes: Math.max(0, Math.round(firstComment.delayMinutes)),
        };
      }

      if (postingMode === "schedule") {
        // Per-platform times only exist for BIGBANG users; equal times collapse to one scheduledFor.
        const resolution = scheduling.enabled
          ? resolveScheduleTimes({
              accounts: selectedAccounts,
              perPlatform: scheduling.perPlatform,
              platformTimes: scheduling.platformTimes,
              scheduledDate,
              scheduledTime,
            })
          : null;
        if (resolution?.kind === "staggered") {
          body.accountSchedules = resolution.accountSchedules;
          Object.assign(body, repeat.plan(resolution.earliest));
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
          Object.assign(body, repeat.plan(scheduledFor));
        }
      }

      if (scheduling.enabled && scheduling.categoryId) {
        body.categoryId = scheduling.categoryId;
      }

      const filteredAccountOptions = selectedAccountIds.reduce((acc, accountId) => {
        const options = accountOptions[accountId];
        if (options) {
          acc[accountId] = options;
        }
        return acc;
      }, {} as AccountOptionsMap);

      if (Object.keys(filteredAccountOptions).length > 0) {
        body.accountOptions = webAccountOptions(filteredAccountOptions, selectedAccounts);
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

      if (hasFeature(Feature.BIGBANG)) {
        body.utm = normalizeLinkUtm(linkUtm);
      }

      const data = await submitPostMutation.mutateAsync({
        body,
        mode: "create",
        previewId: preview?.id,
        onPostingResult:
          postingMode === "now"
            ? (result) => {
                setPostingResults((current) => mergePostingProgressResult(current, result));
              }
            : undefined,
      });

      saveDestinationSelection(selectedAccountIds);
      // The new post occupies slots, so cached next-slot suggestions are stale.
      if (scheduling.enabled) void queryClient.invalidateQueries({ queryKey: ["posting-slots"] });
      setReceipt(data.post);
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
        rememberFeedbackMoment("post_scheduled");
        router.push("/?tab=scheduled");
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : copy("Failed to create post. Please try again.");
      if (postingMode === "schedule" && isScheduledTimeError(error)) {
        setScheduleError(errorMessage);
      } else if (postingMode !== "now" && !isTrialSubmissionError(error)) {
        setSubmissionError(errorMessage);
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
      }),
    ).length > 0;

  const isFormValid =
    composer.isContentValid &&
    !trialAllowance.blocked &&
    !hasStaggeredTimeErrors &&
    (postingMode !== "schedule" || (scheduledDate && scheduledTime && !scheduleError));

  return (
    <PostComposer
      postingMode={postingMode}
      onPostingModeChange={setPostingMode}
      onSubmit={handleSubmit}
      onCancel={() => router.push("/")}
      disabled={!isFormValid}
      submitting={submitPostMutation.isPending}
      validating={composer.validationLoading}
      header={
        <>
          <div className="mb-6 animate-reveal">
            <ComposerHeading
              actions={
                <>
                  <CreatePostWebMcp />
                  <ComposerClearButton
                    enabled={hasDraftContent}
                    onClick={() => {
                      composer.resetFeedback();
                      scheduling.reset();
                      repeat.reset();
                      resetDraftToDefaults();
                      toast.success(copy("Draft cleared"));
                    }}
                  />
                </>
              }
            />
          </div>
          <PreviewImport accounts={accounts} loading={accountsLoading} userId={userId} />
        </>
      }
      quote={
        quotePostId ? (
          <QuotePostCard
            sourcePost={quotePost}
            isLoading={quotePostLoading}
            isError={quotePostError}
            selectedPlatforms={selectedAccounts.map((account) => account.platform)}
            onRemove={() => setQuotePostId(null)}
          />
        ) : null
      }
      destinations={composer.sections.destinations}
      content={
        <div className="space-y-4">
          {composer.sections.content({ maxThreadSegments: trialAllowance.maxThreadSegments })}
        </div>
      }
      mediaOptions={
        scheduling.enabled ? (
          <>
            {composer.sections.mediaOptions}
            <CategoryPicker value={scheduling.categoryId} onChange={scheduling.setCategoryId} />
          </>
        ) : (
          composer.sections.mediaOptions
        )
      }
      schedule={
        <div id="composer-time" tabIndex={-1} className="space-y-2 scroll-mt-24">
          <HelpLink path="/scheduling#timezones">{copy("Scheduling and timezone help")}</HelpLink>
          <SchedulePicker
            after={quotePost?.status === "scheduled" ? quotePost.scheduledFor : null}
            scheduledDate={scheduledDate}
            scheduledTime={scheduledTime}
            onScheduledDateChange={setScheduledDate}
            onScheduledTimeChange={setScheduledTime}
            advanced={{ accounts: selectedAccounts, scheduling }}
          />
          {repeat.picker(scheduledDate, scheduledTime)}
          <TrialExpiryScheduleWarningNotice scheduledFor={scheduledForPreview} />
          {scheduleError ? (
            <p role="alert" className="text-sm text-destructive">
              {scheduleError}
            </p>
          ) : null}
        </div>
      }
      platformOptions={composer.sections.platformOptions}
      feedback={
        <div className="space-y-3">
          {submissionError && (
            <p
              role="alert"
              className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive wrap-anywhere">
              {submissionError}
            </p>
          )}
          {storageError && (
            <div className="p-3 rounded-lg border border-destructive/30 bg-destructive/10 text-sm">
              <div className="flex items-center gap-1.5 text-destructive">
                <AlertTriangle className="h-3.5 w-3.5" />
                <p className="font-medium">{copy("Draft is not being saved")}</p>
              </div>
              <p className="mt-1 text-muted-foreground">{storageError}</p>
            </div>
          )}

          {selectedAccountIds.length === 0 && <ComposerDestinationNotice />}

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

          {composer.sections.validationFeedback}
          {composer.sections.summary()}
        </div>
      }
      preview={composer.sections.preview(scheduledForPreview)}>
      <PostLinksModal
        receipt={receipt}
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
    </PostComposer>
  );
}
