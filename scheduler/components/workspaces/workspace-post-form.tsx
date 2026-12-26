"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

import { useRouter } from "next/navigation";

import { Feature } from "@prisma/client";
import { isQuoteCapablePlatform } from "@simple-post/sdk/platform-names";
import { toast } from "sonner";

import { normalizeDelayHours } from "@/components/edit-post-draft";
import { HelpLink } from "@/components/help-link";
import { usePostDraft, useOptionalPostDraft } from "@/components/post-draft-context";
import { QuoteCoverageNotice } from "@/components/quote-coverage-notice";
import { useRepeatSchedule } from "@/components/repeat-picker";
import { SchedulePickerView } from "@/components/schedule-picker-view";
import { BigBangSchedulePicker } from "@/components/scheduling/bigbang-schedule-picker";
import { CategoryPicker } from "@/components/scheduling/category-picker";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { useSharedComposer } from "@/components/use-shared-composer";
import { getPlatformName, normalizePlatformId } from "@/components/visual/platforms";
import { useLeaveGuard } from "@/components/unsaved-changes";
import { ComposerDestinationNotice, PostComposer } from "@/components/visual/post-composer";
import { useFeatures } from "@/hooks/use-features";
import { scheduledTimeMessage } from "@/lib/i18n/scheduled-time-display";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { normalizeLinkUtm } from "@/lib/link-utm/schema";
import { WEB_UPLOAD_MAX_FILES } from "@/lib/media-limits";
import { preferredPostAccountIds, rememberPostAccountIds } from "@/lib/posting/account-selection";
import { slotDestinations, type SlotPrefill } from "@/lib/scheduling/slot-link";
import { getLocalScheduledDateTimeError } from "@/lib/validations/scheduled-time";
import type { Variant } from "@/lib/workspaces/contracts";
import type { PostingMode } from "@/types";

import { defaultPlannedTime, splitLocalTime, workspaceVariantsFromDraft } from "./composer-draft";
import { workspaceMedia } from "./media";
import { TeamPlanning } from "./team-planning";
import {
  canChangeDelivery,
  workspacePostIntent,
  localTime,
  platformName,
  type Item,
  type Run,
  type Workspace,
} from "./types";
import { workspaceHref } from "./workspace-href";

interface WorkspacePostFormProps {
  workspace: Workspace;
  post?: Item;
  recycle?: Item;
  plannedDay?: Date;
  slot?: SlotPrefill;
  busy: boolean;
  run: Run;
  close: () => void;
}

/** Adds workspace approval, ownership and shared files to the Personal composer. */
export function WorkspacePostForm(props: WorkspacePostFormProps) {
  const { copy } = useUiCopy();
  // An edited post's draft exists once the workspace has loaded in the route layout.
  return useOptionalPostDraft() ? (
    <WorkspacePostFormContent {...props} />
  ) : (
    <p role="status">{copy("Loading workspace…")}</p>
  );
}

function WorkspacePostFormContent({
  workspace: w,
  post,
  recycle,
  plannedDay,
  slot,
  busy,
  run,
  close,
}: WorkspacePostFormProps) {
  const { copy, locale } = useUiCopy();
  const { hasFeature } = useFeatures();
  const router = useRouter();
  const userId = w.member.userId;
  const locked = !!post?.deliveredAt && (!w.member.approver || !canChangeDelivery(post));
  const repeat = useRepeatSchedule(post?.repeatRule);
  const composerPath = recycle ? `/posts/${recycle.id}/duplicate` : post ? `/posts/${post.id}/edit` : "/schedule";

  const selectedMode = usePostDraft().planning?.mode ?? (post?.plannedAt || plannedDay ? "schedule" : "draft");
  const mode: PostingMode = locked || (selectedMode === "now" && !w.member.approver) ? "draft" : selectedMode;
  const composer = useSharedComposer({
    postingMode: mode,
    requireTikTokConsent: mode !== "draft",
    tiktokConsentId: "tiktok-consent-workspace",
    advancedHref: (accountId) => workspaceHref(`${composerPath}/advanced/${accountId}`, w.id),
    onSelectionChange: post ? undefined : (ids) => rememberPostAccountIds(ids, userId, w.id),
  });
  const { draft, accounts, accountsLoading, selectedAccounts } = composer;
  const leaveGuard = useLeaveGuard();
  const {
    media,
    selectedAccountIds,
    scheduledDate,
    scheduledTime,
    planning,
    quotePostId,
    linkUtm,
    repostSettings,
    isHydrated,
    hasDraftContent,
    setMedia,
    setScheduledDate,
    setScheduledTime,
    setPlanning,
    setQuotePostId,
    setSelectedAccountIds,
    applyDefaultAccountIds,
    resetDraft,
  } = draft;

  const plannedDayApplied = useRef(false);
  // New posts start from the destinations last used in this workspace, like Personal.
  useEffect(() => {
    if (post || recycle || plannedDay || plannedDayApplied.current || !isHydrated || accountsLoading) return;
    const defaults = preferredPostAccountIds(accounts, userId, w.id);
    if (defaults?.length) applyDefaultAccountIds(defaults);
  }, [accounts, accountsLoading, applyDefaultAccountIds, isHydrated, post, recycle, plannedDay, userId, w.id]);

  // Calendar click-through: /schedule?day=… plans the new post on that day.
  const [defaultPlan] = useState(() =>
    slot && plannedDay ? localTime(plannedDay.toISOString()) : defaultPlannedTime(plannedDay),
  );
  useEffect(() => {
    if (accountsLoading || post || !plannedDay || !isHydrated || plannedDayApplied.current) return;
    plannedDayApplied.current = true;
    const plan = splitLocalTime(defaultPlan);
    const destinations = slot && slotDestinations(accounts, slot);
    if (destinations) setSelectedAccountIds(destinations);
    else {
      const defaults = preferredPostAccountIds(accounts, userId, w.id);
      if (defaults?.length) applyDefaultAccountIds(defaults);
    }
    setPlanning({ dueAt: "", ...planning, mode: "schedule", ...(slot && { categoryId: slot.category }) });
    setScheduledDate(plan.scheduledDate);
    setScheduledTime(plan.scheduledTime);
    router.replace(workspaceHref("/schedule", w.id), { scroll: false });
  }, [
    accounts,
    accountsLoading,
    slot,
    setSelectedAccountIds,
    userId,
    applyDefaultAccountIds,
    planning,
    setPlanning,
    defaultPlan,
    isHydrated,
    plannedDay,
    post,
    router,
    setScheduledDate,
    setScheduledTime,
    w.id,
  ]);

  const fallbackPlan = splitLocalTime(defaultPlan);
  const date = scheduledDate || fallbackPlan.scheduledDate;
  const time = scheduledTime || fallbackPlan.scheduledTime;
  const planned = `${date}T${time}`;
  const validDate = Number.isFinite(Date.parse(planned)) ? new Date(planned) : undefined;
  const initialPlan = post?.plannedAt ? localTime(post.plannedAt) : undefined;

  const bigBang = hasFeature(Feature.BIGBANG);
  const pickerProps = {
    scheduledDate: date,
    scheduledTime: time,
    onScheduledDateChange: setScheduledDate,
    onScheduledTimeChange: setScheduledTime,
  };
  const plan = {
    categoryId: planning?.categoryId === undefined ? (post?.categoryId ?? null) : planning.categoryId,
    mode,
    ownerId: planning?.ownerId === undefined ? userId : planning.ownerId,
    dueAt: planning?.dueAt ?? "",
  };
  const timed = mode === "schedule";
  const updatePlanning = (change: Partial<typeof plan>) => setPlanning({ ...plan, ...planning, ...change });

  // The revision this edit started from, so a concurrent change is reported instead of overwritten.
  const baseRevision = planning?.baseRevision ?? post?.revision;

  // Variants saved before workspace accounts were required stay with the post until removed.
  const [unassigned, setUnassigned] = useState<Variant[]>(
    () => (post ?? recycle)?.variants.filter((v) => !v.accountId) ?? [],
  );

  const selectedPlatforms = new Set(selectedAccounts.map((account) => normalizePlatformId(account.platform)));
  const quoteSources = w.posts.flatMap(
    (item) =>
      item.reviews
        .find((review) => review.id === item.currentReviewId)
        ?.deliveries.filter(
          (delivery) =>
            ["scheduled", "published"].includes(delivery.status) &&
            delivery.accounts.some((account) => {
              const platform = normalizePlatformId(account.platform);
              return selectedPlatforms.has(platform) && isQuoteCapablePlatform(platform);
            }),
        )
        .map((delivery) => ({ id: delivery.id, title: item.title })) ?? [],
  );
  const quotedDelivery = w.posts
    .flatMap((item) => item.reviews.flatMap((review) => review.deliveries))
    .find((delivery) => delivery.id === quotePostId);
  const quotedPlatforms = new Set(
    quotedDelivery?.accounts
      .filter((account) => quotedDelivery.status === "scheduled" || account.success)
      .map((account) => normalizePlatformId(account.platform)),
  );
  const missingQuotePlatforms = quotedDelivery
    ? [...selectedPlatforms].filter((platform) => isQuoteCapablePlatform(platform) && !quotedPlatforms.has(platform))
    : [];
  const unquotablePlatforms = [...selectedPlatforms].filter((platform) => !isQuoteCapablePlatform(platform));
  const libraryFiles = w.files.filter((file) => !media.some((item) => item.id === file.id));
  const currentReview = post?.reviews.find((review) => review.id === post.currentReviewId);

  const canSave =
    !(timed && repeat.invalid(date, time)) &&
    !busy &&
    !composer.uploading &&
    !accountsLoading &&
    (mode === "draft" || composer.isContentValid) &&
    !!validDate &&
    (selectedAccountIds.length > 0 || unassigned.length > 0);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    composer.setSubmitAttempted(true);
    if (!canSave || !validDate) return;

    const error = timed && getLocalScheduledDateTimeError(date, time);
    if (error) {
      toast.error(scheduledTimeMessage(error, copy));
      return;
    }
    const previous =
      (post ?? recycle)?.variants.filter((variant) => variant.accountId || unassigned.includes(variant)) ?? [];
    const variants = locked
      ? post.variants
      : workspaceVariantsFromDraft({ workspaceId: w.id, files: w.files, draft, accounts, previous });
    if (variants.length === 0) return;
    const repost = repostSettings.enabled
      ? { enabled: true, delayHours: normalizeDelayHours(repostSettings.delayHours) }
      : post?.repost?.enabled === false
        ? post.repost
        : null;
    const fields = {
      intent: locked ? undefined : workspacePostIntent(mode, w.member.approver),
      plannedAt: locked
        ? post.plannedAt
        : timed
          ? post && planned === initialPlan
            ? post.plannedAt
            : validDate.toISOString()
          : null,
      dueAt: plan.dueAt ? new Date(plan.dueAt).toISOString() : null,
      ownerId: plan.ownerId || null,
      quotePostId: locked ? (post.quotePostId ?? null) : quotePostId || null,
      repost: locked ? (post.repost ?? null) : repost,
      ...(bigBang && !locked ? { categoryId: plan.categoryId } : {}),
      ...(bigBang ? { utm: locked ? (post.utm ?? null) : normalizeLinkUtm(linkUtm) } : {}),
      variants,
    };
    let repeats;
    try {
      if (!locked && timed && fields.plannedAt) repeats = repeat.plan(new Date(fields.plannedAt));
    } catch (error) {
      if (error instanceof Error) toast.error(error.message);
      return;
    }
    const saved = await run(
      post
        ? { action: "edit", postId: post.id, revision: baseRevision ?? post.revision, ...repeats, ...fields }
        : { action: "createPost", ...repeats, ...fields },
    );
    if (!saved) return;
    draft.markSaved();
    if (!locked)
      toast.success(
        mode === "draft" ? copy("Draft saved") : w.member.approver ? copy("Post saved") : copy("Submitted for review"),
      );
    if (post) {
      close();
      return;
    }
    rememberPostAccountIds(selectedAccountIds, userId, w.id);
    resetDraft();
  }

  const lock = (node: ReactNode) => (
    <fieldset disabled={locked} className="min-w-0 space-y-4">
      {node}
    </fieldset>
  );

  return (
    <PostComposer
      hidePostingMode={locked}
      postingMode={mode}
      disablePostNow={!w.member.approver}
      onPostingModeChange={(mode) => updatePlanning({ mode })}
      scheduleLabel={
        w.member.approver ? (post?.deliveredAt ? copy("Save changes") : undefined) : copy("Submit for review")
      }
      submitLabel={post ? copy("Save changes") : copy("Save draft")}
      onSubmit={submit}
      onCancel={() => leaveGuard(close)}
      disabled={!canSave}
      submitting={busy}
      onClear={
        post
          ? undefined
          : () => {
              rememberPostAccountIds([], userId, w.id);
              composer.resetFeedback();
              repeat.reset();
              resetDraft();
              toast.success(copy("Draft cleared"));
            }
      }
      clearEnabled={hasDraftContent || selectedAccountIds.length > 0}
      quote={
        !locked && (quoteSources.length > 0 || quotePostId) ? (
          <Label className="min-w-0 flex-col items-stretch">
            {copy("Quote post")}
            <NativeSelect value={quotePostId ?? ""} onChange={(event) => setQuotePostId(event.target.value || null)}>
              <option value="">{copy("No post selected")}</option>
              {quotePostId && !quoteSources.some((source) => source.id === quotePostId) ? (
                <option value={quotePostId}>{quotePostId}</option>
              ) : null}
              {quoteSources.map((source) => (
                <option key={source.id} value={source.id}>
                  {source.title}
                </option>
              ))}
            </NativeSelect>
            <QuoteCoverageNotice missingPlatforms={missingQuotePlatforms} />
            {quotedDelivery && unquotablePlatforms.length > 0 && (
              <p className="text-xs font-normal text-muted-foreground">
                {copy("{{platforms}} do not support quotes, so those destinations receive a regular post.", {
                  count: unquotablePlatforms.length,
                  platforms: new Intl.ListFormat(locale, { type: "conjunction" }).format(
                    unquotablePlatforms.map((platform) => getPlatformName(platform)),
                  ),
                })}
              </p>
            )}
          </Label>
        ) : null
      }
      destinations={lock(
        <>
          {composer.sections.destinations}
          {unassigned.map((variant) => (
            <div
              key={`draft:${variant.platform}`}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border px-3.5 py-3">
              <p className="text-sm text-muted-foreground">
                {copy("Select a workspace account for {{platform}} above.", {
                  platform: platformName[variant.platform],
                })}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setUnassigned((list) => list.filter((item) => item !== variant))}>
                {copy("Delete")}
              </Button>
            </div>
          ))}
        </>,
      )}
      content={lock(
        <>
          {composer.sections.content()}
          {media.length < WEB_UPLOAD_MAX_FILES && libraryFiles.length > 0 && (
            <Label className="min-w-0 flex-col items-stretch">
              {copy("Attach an existing file")}
              <NativeSelect
                value=""
                onChange={(event) => {
                  const file = w.files.find((item) => item.id === event.target.value);
                  if (file) setMedia([...media, workspaceMedia(w.id, file)]);
                }}>
                <option value="" disabled>
                  {copy("Select file")}
                </option>
                {libraryFiles.map((file) => (
                  <option key={file.id} value={file.id}>
                    {file.filename}
                  </option>
                ))}
              </NativeSelect>
            </Label>
          )}
        </>,
      )}
      mediaOptions={lock(
        <>
          {composer.sections.mediaOptions}
          {bigBang && (
            <CategoryPicker
              workspaceId={w.id}
              disabled={locked}
              value={plan.categoryId}
              onChange={(categoryId) => updatePlanning({ categoryId })}
            />
          )}
        </>,
      )}
      schedule={
        <>
          <HelpLink path="/scheduling#timezones">{copy("Scheduling and timezone help")}</HelpLink>
          {bigBang ? (
            <BigBangSchedulePicker
              {...pickerProps}
              workspaceId={w.id}
              accounts={selectedAccounts}
              scheduling={{ categoryId: plan.categoryId }}
              excludePostId={currentReview?.deliveries.find((d) => d.status === "scheduled")?.id}
            />
          ) : (
            <SchedulePickerView
              {...pickerProps}
              settingsHref={workspaceHref("/workspaces/settings", w.id) + "#posting-slots"}
            />
          )}
          {w.member.role !== "Viewer" && !locked && repeat.picker(date, time)}
        </>
      }
      platformOptions={lock(composer.sections.platformOptions)}
      addons={
        <>
          <TeamPlanning
            members={w.members}
            ownerId={plan.ownerId}
            dueAt={plan.dueAt}
            onOwnerChange={(ownerId) => updatePlanning({ ownerId })}
            onDeadlineChange={(dueAt) => updatePlanning({ dueAt })}
          />
          {bigBang && (
            <p className="text-sm text-muted-foreground">
              {copy("First comments are available in your personal workspace only.")}
            </p>
          )}
          {currentReview && (!currentReview.outcome || currentReview.outcome === "approved") && !locked && (
            <p className="text-sm text-muted-foreground">
              {copy("Changing the content, destination, or planned time requires a new review.")}
            </p>
          )}
        </>
      }
      feedback={
        <div className="space-y-3">
          {selectedAccountIds.length === 0 && unassigned.length === 0 && <ComposerDestinationNotice />}
          {composer.sections.validationFeedback}
          {!locked && composer.sections.summary(w.name)}
        </div>
      }
      submitNotice={!locked && composer.sections.submitNotice(workspaceHref(composerPath, w.id))}
      preview={composer.sections.preview(timed ? validDate : undefined)}
    />
  );
}
