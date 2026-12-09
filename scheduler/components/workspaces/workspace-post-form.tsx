"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

import { useRouter } from "next/navigation";

import { isQuoteCapablePlatform } from "@simple-post/sdk/platform-names";
import { toast } from "sonner";

import { normalizeDelayHours } from "@/components/edit-post-draft";
import { HelpLink } from "@/components/help-link";
import { useOptionalPostDraft } from "@/components/post-draft-context";
import { ScheduleDateTimePicker } from "@/components/schedule-date-time-picker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { useSharedComposer } from "@/components/use-shared-composer";
import { normalizePlatformId } from "@/components/visual/platforms";
import { ComposerDestinationNotice, PostComposer } from "@/components/visual/post-composer";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { WEB_UPLOAD_MAX_FILES } from "@/lib/media-limits";
import { preferredPostAccountIds, rememberPostAccountIds } from "@/lib/posting/account-selection";
import type { Variant } from "@/lib/workspaces/contracts";

import { defaultPlannedTime, splitLocalTime, workspaceVariantsFromDraft } from "./composer-draft";
import { workspaceMedia } from "./media";
import { localTime, platformName, type Item, type Run, type Workspace } from "./types";
import { workspaceHref } from "./workspace-href";

interface WorkspacePostFormProps {
  workspace: Workspace;
  post?: Item;
  plannedDay?: Date;
  busy: boolean;
  run: Run;
  close: () => void;
}

/**
 * Creates and edits team workspace posts with the Personal composer. The
 * shared composer supplies destinations, content, per-account settings,
 * platform options, validation and preview; this form only adds what a team
 * post has on top: a planned publication instead of posting now, the title,
 * owner and internal deadline, the review notice, the workspace file library
 * and quoting another workspace post.
 */
export function WorkspacePostForm(props: WorkspacePostFormProps) {
  const { copy } = useUiCopy();
  // An edited post's draft exists once the workspace has loaded in the route layout.
  return useOptionalPostDraft() ? (
    <WorkspacePostFormContent {...props} />
  ) : (
    <p role="status">{copy("Loading workspace…")}</p>
  );
}

function WorkspacePostFormContent({ workspace: w, post, plannedDay, busy, run, close }: WorkspacePostFormProps) {
  const { copy } = useUiCopy();
  const router = useRouter();
  const userId = w.member.userId;
  const locked = !!post?.deliveredAt;
  const composerPath = post ? `/posts/${post.id}/edit` : "/schedule";

  const composer = useSharedComposer({
    // Approved team posts are scheduled, so show every issue as a scheduled post would.
    postingMode: "schedule",
    // Saving is a draft; the owner publishes the approved version later.
    requireTikTokConsent: false,
    tiktokConsentId: "tiktok-consent-workspace",
    advancedHref: (accountId) => workspaceHref(`${composerPath}/advanced/${accountId}`, w.id),
    onSelectionChange: post ? undefined : (ids) => rememberPostAccountIds(ids, userId, w.id),
    shouldApplyTikTokInteractionDefaults: (accountId) => !post?.variants.some((v) => v.accountId === accountId),
  });
  const { draft, accounts, accountsLoading, selectedAccounts } = composer;
  const {
    media,
    selectedAccountIds,
    scheduledDate,
    scheduledTime,
    planning,
    quotePostId,
    repostSettings,
    isHydrated,
    hasDraftContent,
    setMedia,
    setScheduledDate,
    setScheduledTime,
    setPlanning,
    setQuotePostId,
    applyDefaultAccountIds,
    resetDraft,
  } = draft;

  // New posts start from the destinations last used in this workspace, like Personal.
  useEffect(() => {
    if (post || !isHydrated || accountsLoading) return;
    const defaults = preferredPostAccountIds(accounts, userId, w.id);
    if (defaults?.length) applyDefaultAccountIds(defaults);
  }, [accounts, accountsLoading, applyDefaultAccountIds, isHydrated, post, userId, w.id]);

  // Calendar click-through: /schedule?day=… plans the new post on that day.
  const [defaultPlan] = useState(() => defaultPlannedTime(plannedDay));
  const plannedDayApplied = useRef(false);
  useEffect(() => {
    if (post || !plannedDay || !isHydrated || plannedDayApplied.current) return;
    plannedDayApplied.current = true;
    const plan = splitLocalTime(defaultPlan);
    setScheduledDate(plan.scheduledDate);
    setScheduledTime(plan.scheduledTime);
    router.replace(workspaceHref("/schedule", w.id), { scroll: false });
  }, [defaultPlan, isHydrated, plannedDay, post, router, setScheduledDate, setScheduledTime, w.id]);

  const fallbackPlan = splitLocalTime(defaultPlan);
  const date = scheduledDate || fallbackPlan.scheduledDate;
  const time = scheduledTime || fallbackPlan.scheduledTime;
  const planned = `${date}T${time}`;
  const validDate = Number.isFinite(Date.parse(planned)) ? new Date(planned) : undefined;
  const initialPlan = post ? localTime(post.plannedAt) : undefined;

  const plan = {
    title: planning?.title ?? "",
    ownerId: planning?.ownerId === undefined ? userId : planning.ownerId,
    dueAt: planning?.dueAt ?? "",
  };
  const updatePlanning = (change: Partial<typeof plan>) =>
    setPlanning({ title: "", dueAt: "", ...planning, ...change });

  // The revision this edit started from, so a concurrent change is reported instead of overwritten.
  const baseRevision = planning?.baseRevision ?? post?.revision;

  // Variants saved before workspace accounts were required stay with the post until removed.
  const [unassigned, setUnassigned] = useState<Variant[]>(() => post?.variants.filter((v) => !v.accountId) ?? []);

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
  const libraryFiles = w.files.filter((file) => !media.some((item) => item.id === file.id));
  const currentReview = post?.reviews.find((review) => review.id === post.currentReviewId);

  const canSave =
    !busy &&
    !composer.uploading &&
    !accountsLoading &&
    !!validDate &&
    (selectedAccountIds.length > 0 || unassigned.length > 0);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    composer.setSubmitAttempted(true);
    if (!canSave || !validDate) return;

    const previous = post?.variants.filter((variant) => variant.accountId || unassigned.includes(variant)) ?? [];
    const variants = locked
      ? post.variants
      : workspaceVariantsFromDraft({ workspaceId: w.id, files: w.files, draft, accounts, previous });
    if (variants.length === 0) return;
    const firstCaption = variants
      .find((variant) => variant.caption.trim())
      ?.caption.trim()
      .slice(0, 80);
    const repost = repostSettings.enabled
      ? { enabled: true, delayHours: normalizeDelayHours(repostSettings.delayHours) }
      : post?.repost?.enabled === false
        ? post.repost
        : null;
    const fields = {
      title: locked ? post.title : plan.title.trim() || firstCaption || "Untitled post",
      plannedAt: post && (locked || planned === initialPlan) ? post.plannedAt : validDate.toISOString(),
      dueAt: plan.dueAt ? new Date(plan.dueAt).toISOString() : null,
      ownerId: plan.ownerId || null,
      quotePostId: locked ? (post.quotePostId ?? null) : quotePostId || null,
      repost: locked ? (post.repost ?? null) : repost,
      variants,
    };
    const saved = await run(
      post
        ? { action: "edit", postId: post.id, revision: baseRevision ?? post.revision, ...fields }
        : { action: "createPost", ...fields },
    );
    if (!saved) return;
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
      // A team post is saved as a draft and goes through review before the owner schedules it.
      postingMode="draft"
      onPostingModeChange={() => undefined}
      submitLabel={post ? copy("Save changes") : copy("Save draft")}
      onSubmit={submit}
      onCancel={close}
      disabled={!canSave}
      submitting={busy}
      onClear={
        post
          ? undefined
          : () => {
              composer.resetFeedback();
              resetDraft();
              toast.success(copy("Draft cleared"));
            }
      }
      clearEnabled={hasDraftContent}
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
      mediaOptions={lock(composer.sections.mediaOptions)}
      when={
        <fieldset disabled={locked} className="space-y-2">
          <legend className="text-sm font-medium">{copy("Planned publication")}</legend>
          <HelpLink path="/scheduling#timezones">{copy("Scheduling and timezone help")}</HelpLink>
          {post && initialPlan && initialPlan.slice(0, 10) < localTime(new Date().toISOString()).slice(0, 10) ? (
            // The date picker only offers future days; keep a past plan editable.
            <Input
              aria-label={copy("Planned publication date and time")}
              type="datetime-local"
              required
              value={planned}
              onChange={(event) => {
                const next = splitLocalTime(event.target.value);
                setScheduledDate(next.scheduledDate);
                setScheduledTime(next.scheduledTime);
              }}
            />
          ) : (
            <ScheduleDateTimePicker
              hideLabel
              scheduledDate={date}
              scheduledTime={time}
              onScheduledDateChange={setScheduledDate}
              onScheduledTimeChange={setScheduledTime}
            />
          )}
        </fieldset>
      }
      platformOptions={lock(composer.sections.platformOptions)}
      addons={
        <section className="space-y-4">
          <h2 className="text-sm font-semibold">{copy("Team planning")}</h2>
          <Label className="min-w-0 flex-col items-stretch">
            {copy("Post title (optional)")}
            <Input
              maxLength={80}
              value={locked ? post.title : plan.title}
              disabled={locked}
              onChange={(event) => updatePlanning({ title: event.target.value })}
            />
          </Label>
          <div className="grid gap-4 sm:grid-cols-[repeat(auto-fit,minmax(10rem,1fr))]">
            <Label className="min-w-0 flex-col items-stretch">
              {copy("Owner")}
              <NativeSelect
                value={plan.ownerId ?? ""}
                onChange={(event) => updatePlanning({ ownerId: event.target.value || null })}>
                <option value="">{copy("Unassigned")}</option>
                {w.members.map((member) => (
                  <option key={member.userId} value={member.userId}>
                    {member.user.name}
                  </option>
                ))}
              </NativeSelect>
            </Label>
            <Label className="min-w-0 flex-col items-stretch">
              {copy("Internal deadline")}
              <Input
                type="datetime-local"
                value={plan.dueAt}
                onChange={(event) => updatePlanning({ dueAt: event.target.value })}
              />
            </Label>
          </div>
          {currentReview && (!currentReview.outcome || currentReview.outcome === "approved") && !locked && (
            <p className="text-sm text-muted-foreground">
              {copy("Changing the content, destination, or planned time requires a new review.")}
            </p>
          )}
        </section>
      }
      feedback={
        <div className="space-y-3">
          {selectedAccountIds.length === 0 && unassigned.length === 0 && <ComposerDestinationNotice />}
          {composer.sections.validationFeedback}
        </div>
      }
      preview={composer.sections.preview(validDate)}
    />
  );
}
