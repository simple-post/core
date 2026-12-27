"use client";

import { use, useState } from "react";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";

import { Feature } from "@prisma/client";
import { Calendar, Clock, Copy, Edit, AlertCircle, FileText, MessageSquarePlus, Quote, Send } from "lucide-react";
import { toast } from "sonner";

import { PostAnalyticsPanel } from "@/components/analytics/post-analytics-panel";
import { DeliveryReceipts } from "@/components/delivery-receipts";
import { DestinationSummary } from "@/components/destination-summary";
import { PublishFailedReport } from "@/components/feedback/publish-failed-report";
import { HelpLink } from "@/components/help-link";
import { Navbar } from "@/components/navbar";
import { PlatformIconBadge } from "@/components/platform-icons";
import { PostNote } from "@/components/post-note";
import { QuoteCoverageNotice } from "@/components/quote-coverage-notice";
import { SchedulePostDialog } from "@/components/schedule-post-dialog";
import { CategoryBadge } from "@/components/scheduling/category-dot";
import { RepeatBadge } from "@/components/scheduling/repeat-badge";
import { SharePost } from "@/components/share-post";
import { TikTokRecoveryNotice } from "@/components/tiktok-recovery-notice";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { UiCopy } from "@/components/ui-copy";
import { ComposerValidation } from "@/components/visual/composer-validation";
import { ScheduleButton, DeletePostAction } from "@/components/visual/post-actions";
import { TeamScreen } from "@/components/workspaces/team-screen";
import { PlatformPostPreview, PublishedPostLinks } from "@/features/platform-preview";
import { useAccounts } from "@/hooks/use-accounts";
import { useWorkspaceReadOnly } from "@/hooks/use-billing";
import { useFeatures } from "@/hooks/use-features";
import { useMoveToDraft } from "@/hooks/use-move-to-draft";
import { useDeletePost, useSubmitPost } from "@/hooks/use-mutations";
import { useDeletePostSeries, usePostSeries } from "@/hooks/use-post-series";
import { usePost } from "@/hooks/use-posts";
import { useWorkspaceScope } from "@/hooks/use-workspace-scope";
import { reconnectHref } from "@/lib/accounts/reconnect-navigation";
import { getAccountDisplayName, getPlatformById } from "@/lib/config";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { tagPostContent } from "@/lib/link-utm/apply";
import { logClientError } from "@/lib/logger/client";
import { failureReasons } from "@/lib/posting/failure-display";
import { postNowQuestion } from "@/lib/posting/post-now-question";
import { isInstagramPhoto, isUncertainPostingResult } from "@/lib/posting/progress-client";
import { publishedDestinations } from "@/lib/posting/published-destinations";
import { disconnectedPublications } from "@/lib/posting/published-links";
import { platformsMissingQuoteSource } from "@/lib/quote/targets";
import { webAccountOptions } from "@/lib/scheduling/web-options";
import { cn } from "@/lib/utils";
import { validatePostForResolvedAccounts } from "@/lib/validation/post-validation";
import type { ConnectedAccount } from "@/types";

type FailedPlatform = {
  accountId?: string;
  platform?: string;
  message?: string;
  error?: string;
};

export default function PostDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const workspace = useWorkspaceScope().id;
  const { id } = use(params);
  return workspace ? (
    <TeamScreen key={workspace + id} id={workspace} postId={id} view="detail" />
  ) : (
    <PersonalPostPage params={params} />
  );
}
function PersonalPostPage({ params }: { params: Promise<{ id: string }> }) {
  const { copy, locale } = useUiCopy();
  const { id } = use(params);
  const { hasFeature } = useFeatures();
  const readOnly = useWorkspaceReadOnly();
  const router = useRouter();
  const { data: post, isLoading: postLoading } = usePost(id, { live: true });
  const { data: quotePost } = usePost(post?.quotePostId ?? "");
  const { data: accounts = [], isLoading: accountsLoading } = useAccounts();
  const moveToDraft = useMoveToDraft(post);
  const confirm = useConfirm();
  const deletePostMutation = useDeletePost();
  const deleteSeriesMutation = useDeletePostSeries();
  const series = usePostSeries(post);
  const submitPostMutation = useSubmitPost();
  const requestedAction = useSearchParams().get("action");
  const [showDeleteDialog, setShowDeleteDialog] = useState(requestedAction === "delete");
  const [showScheduleDialog, setShowScheduleDialog] = useState(false);

  const loading = postLoading || accountsLoading;

  const handleDelete = async () => {
    try {
      await deletePostMutation.mutateAsync(id);
      router.push("/");
    } catch (error) {
      logClientError(error, "Failed to delete post", { postId: id });
      toast.error(copy("Failed to delete post. Please try again."));
    }
  };

  const deleteSeries = () =>
    deleteSeriesMutation.mutate(id, {
      onSuccess: ({ deleted }) => {
        toast.success(copy("{{count, number}} scheduled posts deleted", { count: deleted }));
        router.push("/?tab=scheduled");
      },
      onError: (error) => toast.error(error.message),
    });

  const handlePostNow = async () => {
    if (!post) return;

    const toastId = toast.loading(copy("Posting draft..."));

    try {
      const data = await submitPostMutation.mutateAsync({
        mode: "edit",
        postId: post.id,
        body: {
          message: post.message,
          accountIds: post.accountIds,
          postingMode: "now",
          accountOptions: webAccountOptions(
            post.accountOptions,
            accounts.filter((a) => post.accountIds.includes(a.id)),
          ),
          expectedUpdatedAt: post.updatedAt ? new Date(post.updatedAt).toISOString() : undefined,
          accountOverrides: post.accountOverrides,
          repost: {
            enabled: post.repostEnabled === true,
            delayHours: post.repostDelayHours ?? 12,
          },
          ...(hasFeature("BIGBANG") && post.firstCommentEnabled
            ? {
                firstComment: {
                  enabled: true,
                  text: post.firstCommentText ?? "",
                  delayMinutes: post.firstCommentDelayMinutes ?? 0,
                },
              }
            : {}),
          media: post.media,
          thread: post.thread,
          quotePostId: post.quotePostId ?? null,
        },
      });

      const allSucceeded = data.postingResults?.every((result) => result.success) ?? false;
      if (data.post?.status === "scheduled") {
        toast.info(copy("Your post is saved. Another attempt is scheduled automatically."), { id: toastId });
      } else if (allSucceeded) {
        toast.success(copy("Draft posted."), { id: toastId });
      } else {
        toast.error(copy("Draft could not be posted to every account."), { id: toastId });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : copy("Failed to post draft.");
      logClientError(error, "Failed to post draft", { postId: post.id });
      toast.error(message, { id: toastId });
    }
  };

  const confirmPostNow = () =>
    confirm(
      postNowQuestion(
        accounts.filter((a) => post?.accountIds.includes(a.id)),
        copy,
        locale,
      ),
      () => void handlePostNow(),
      {
        title: copy("Publish this draft now?"),
        action: copy("Post Now"),
      },
    );

  if (loading) {
    return (
      <div className="min-h-screen bg-background">
        <Navbar />
        <div className="max-w-4xl mx-auto px-[clamp(18px,4vw,48px)] py-12">
          <div className="animate-pulse space-y-4">
            <div className="h-8 bg-secondary rounded w-1/4" />
            <div className="h-64 bg-secondary rounded" />
            <div className="h-32 bg-secondary rounded" />
          </div>
        </div>
      </div>
    );
  }

  if (!post) {
    return (
      <div className="min-h-screen bg-background">
        <Navbar />
        <div className="max-w-4xl mx-auto px-[clamp(18px,4vw,48px)] py-12">
          <div className="text-center space-y-4">
            <h1 className="text-2xl font-semibold">{copy("Post not found")}</h1>
            <Link href="/">
              <Button variant="outline">{copy("Back to dashboard")}</Button>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const preview = publishedDestinations(post, accounts);
  const postAccounts = accounts.filter((a) => preview.accountIds.includes(a.id));
  // Advanced scheduling (BIGBANG): category, and the publish time of each account of a staggered post.
  const bigBang = hasFeature(Feature.BIGBANG);
  const accountScheduleTimes = new Map(
    bigBang ? (post.accountSchedules ?? []).map((row) => [row.accountId, new Date(row.scheduledFor)] as const) : [],
  );
  const isDraft = post.status === "draft";
  const isScheduled = post.status === "scheduled";
  const isFailed = post.status === "failed";
  const needsReconciliation = isFailed && post.needsReconciliation;
  const failedLabel = needsReconciliation ? copy("Check status") : copy("Failed");
  const isPublished = post.status === "published";
  const isPublishing = post.status === "pending";
  const results = Object.values(post.accountResults ?? {});
  const processingFailed = results.some((r) => r.platform === "tiktok" && r.platformData?.status === "FAILED");
  const awaitingConfirmation = results.some(
    (r) => r.platform === "tiktok" && r.success && !r.postUrl && r.platformData?.status !== "PUBLISH_COMPLETE",
  );
  const tagged = tagPostContent(
    { message: post.message, thread: post.thread, accountOverrides: preview.accountOverrides },
    post.utm,
  );
  const readiness = isDraft
    ? validatePostForResolvedAccounts({
        ...tagged,
        accounts: postAccounts,
        media: post.media,
        accountOptions: preview.accountOptions,
        firstComment: post.firstCommentEnabled
          ? { enabled: true, text: post.firstCommentText ?? "", delayMinutes: post.firstCommentDelayMinutes ?? 0 }
          : undefined,
      })
    : null;
  const canQuote = isScheduled || isPublished;
  const failedPlatforms: FailedPlatform[] = Array.isArray(post.errorDetails?.failedPlatforms)
    ? (post.errorDetails.failedPlatforms as FailedPlatform[])
    : [];
  const reasons = failureReasons(post, copy);
  // Accounts can have their own times, so the header names each one.
  const scheduledTimes = [
    ...new Set(
      (bigBang && isScheduled && post.accountSchedules?.length
        ? post.accountSchedules.map((row) => row.scheduledFor)
        : post.scheduledFor
          ? [post.scheduledFor]
          : []
      ).map((at) => new Date(at).getTime()),
    ),
  ].sort((a, b) => a - b);

  return (
    <>
      <div className="min-h-screen bg-background">
        <Navbar />

        <main className="max-w-4xl mx-auto px-[clamp(18px,4vw,48px)] py-8 sm:py-6">
          <div className="animate-reveal flex flex-wrap items-center justify-between gap-x-6 gap-y-5 sm:gap-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <div className="section-kicker !mb-0">
                <span className="section-kicker-dot" />
                <span className="section-kicker-label">
                  {isDraft
                    ? copy("Draft")
                    : isScheduled
                      ? copy("Scheduled")
                      : isFailed
                        ? failedLabel
                        : isPublishing
                          ? copy("Publishing")
                          : processingFailed
                            ? results.length > 1
                              ? copy("Some accounts failed to publish.")
                              : copy("Failed")
                            : awaitingConfirmation
                              ? copy("Submitted")
                              : copy("Published")}
                </span>
              </div>
              <span className="h-3 w-px bg-border" />
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                {isDraft ? (
                  <FileText className="h-3.5 w-3.5" />
                ) : isScheduled ? (
                  <Calendar className="h-3.5 w-3.5" />
                ) : isFailed ? (
                  <AlertCircle className="h-3.5 w-3.5" />
                ) : (
                  <Clock className="h-3.5 w-3.5" />
                )}
                <span>
                  {isDraft
                    ? copy("Saved {{date}}", {
                        date: new Intl.DateTimeFormat(locale, { dateStyle: "long", timeStyle: "short" }).format(
                          new Date(post.updatedAt ?? post.createdAt),
                        ),
                      }) +
                      (post.scheduledFor
                        ? " · " +
                          copy("Planned for {{date}}", {
                            date: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
                              new Date(post.scheduledFor),
                            ),
                          })
                        : "")
                    : scheduledTimes.length > 1
                      ? scheduledTimes
                          .map((at) =>
                            new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(at),
                          )
                          .join(" · ")
                      : (isScheduled || isPublishing) && post.scheduledFor
                        ? new Intl.DateTimeFormat(locale, {
                            weekday: "long",
                            year: "numeric",
                            month: "long",
                            day: "numeric",
                            hour: "numeric",
                            minute: "numeric",
                          }).format(new Date(post.scheduledFor))
                        : new Intl.DateTimeFormat(locale, { dateStyle: "long", timeStyle: "short" }).format(
                            new Date(post.publishedAt || post.createdAt),
                          )}
                </span>
              </div>
              {series && (
                <>
                  <span className="h-3 w-px bg-border" />
                  <RepeatBadge {...series} />
                </>
              )}
              {bigBang && post.category ? (
                <>
                  <span className="h-3 w-px bg-border" />
                  <CategoryBadge category={post.category} /> {post.category.paused && isScheduled && copy("Paused")}
                </>
              ) : null}
            </div>

            {post.workspaceReviewId && hasFeature("TEAM_WORKSPACES") && (
              <Link href={`/workspaces?delivery=${encodeURIComponent(post.id)}`} className="text-sm underline">
                {copy("Managed by team workspace")}
              </Link>
            )}
            {!readOnly && (
              <div className="flex flex-wrap items-center gap-2" aria-label={copy("Post actions")}>
                {!post.workspaceReviewId && <SharePost key={post.id} postId={post.id} />}
                {isDraft && (
                  <Button size="sm" onClick={confirmPostNow} disabled={submitPostMutation.isPending}>
                    <Send className="h-4 w-4" />
                    {submitPostMutation.isPending ? copy("Posting...") : copy("Post Now")}
                  </Button>
                )}
                {!post.workspaceReviewId && (isScheduled || isDraft) && (
                  <ScheduleButton
                    isScheduled={isScheduled}
                    onClick={() => setShowScheduleDialog(true)}
                    disabled={submitPostMutation.isPending}
                  />
                )}
                {moveToDraft && (
                  <Button variant="outline" size="sm" onClick={moveToDraft}>
                    {copy("Move to draft")}
                  </Button>
                )}
                {!post.workspaceReviewId && !needsReconciliation && (isScheduled || isDraft || isFailed) && (
                  <Button asChild variant={isFailed ? "default" : "outline"} size="sm">
                    <Link href={`/posts/${id}/edit`}>
                      <Edit className="h-4 w-4" />
                      {isFailed ? copy("Edit and Retry") : copy("Edit")}
                    </Link>
                  </Button>
                )}
                {isPublished && (
                  <Button asChild variant="outline" size="sm">
                    <Link href={`/posts/${id}/duplicate`}>
                      <Copy className="h-4 w-4" />
                      {hasFeature("BIGBANG") ? copy("Recycle") : copy("Duplicate")}
                    </Link>
                  </Button>
                )}
                {canQuote && (
                  <Button asChild variant="outline" size="sm">
                    <Link href={`/schedule?quotePostId=${id}`}>
                      <UiCopy source="<part1></part1>Quote" components={{ part1: <Quote className="h-4 w-4" /> }} />
                    </Link>
                  </Button>
                )}
                {/* The server refuses to delete a post while it is being sent. */}
                {!isPublishing && (
                  <DeletePostAction
                    open={showDeleteDialog}
                    onOpenChange={setShowDeleteDialog}
                    isDraft={isDraft}
                    hasMedia={post.media.length > 0}
                    busy={deletePostMutation.isPending || deleteSeriesMutation.isPending}
                    onDelete={handleDelete}
                    series={
                      series && series.others > 0 ? { total: series.total, onDeleteAll: deleteSeries } : undefined
                    }
                  />
                )}
              </div>
            )}
          </div>
          <div className="space-y-4 mt-5 animate-reveal animate-reveal-delay-1">
            {post.quotePostId ? (
              <Link href={`/posts/${post.quotePostId}`}>
                <div className="rounded-2xl border border-primary/30 bg-primary/5 p-4 transition-colors hover:bg-primary/10">
                  <div className="flex items-start gap-3">
                    <Quote className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                    <div className="min-w-0">
                      <p className="text-sm font-medium">{copy("Quotes another SimplePost post")}</p>
                      <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-sm text-muted-foreground">
                        {quotePost?.message || copy("Open the source post")}
                      </p>
                      {(isDraft || isScheduled) && quotePost && (
                        <div className="mt-2">
                          <QuoteCoverageNotice
                            missingPlatforms={platformsMissingQuoteSource(quotePost, postAccounts, accounts)}
                          />
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </Link>
            ) : null}

            {!needsReconciliation && <TikTokRecoveryNotice posts={[post]} />}
            {/* Error Message for Failed Posts */}
            {isFailed && (post.errorMessage || post.errorDetails) && (
              <div
                className={cn(
                  "rounded-2xl border p-4",
                  needsReconciliation
                    ? "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400"
                    : "border-destructive/30 bg-destructive/10 text-destructive",
                )}>
                <div className="flex items-start gap-3">
                  <AlertCircle className="h-5 w-5 flex-shrink-0 mt-0.5" />
                  <div className="space-y-2 flex-1 min-w-0">
                    <p className="text-sm font-medium">
                      {needsReconciliation ? copy("Check status") : copy("Post failed")}
                    </p>
                    {!needsReconciliation && (
                      <HelpLink path="/troubleshooting#failed-or-partially-published-posts">
                        {copy("Fix and retry this post safely")}{" "}
                      </HelpLink>
                    )}
                    {reasons.length > 0 && (
                      <ul className="space-y-2 text-sm">
                        {reasons.map((reason, i) => (
                          <li key={i} className="text-muted-foreground wrap-anywhere">
                            {reason.platformName && (
                              <span className="font-medium text-foreground">{reason.platformName}: </span>
                            )}
                            {needsReconciliation ? (reason.detail ?? reason.text) : reason.text}
                            {!needsReconciliation && reason.detail && (
                              <details className="mt-1 text-xs">
                                <summary className="cursor-pointer">{copy("Technical details")}</summary>
                                <p className="mt-1">{reason.detail}</p>
                              </details>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                    {!needsReconciliation && (
                      <PublishFailedReport
                        postId={post.id}
                        errorCode={
                          failedPlatforms.find((failure) => failure.error)?.error ??
                          (post.errorDetails?.code as string | undefined) ??
                          "PUBLISH_FAILED"
                        }
                        platform={failedPlatforms[0]?.platform?.toLowerCase()}
                      />
                    )}
                    {!readOnly && !needsReconciliation && (
                      <div className="flex flex-wrap gap-2">
                        {postAccounts
                          .filter(
                            (account) =>
                              (account.credentialStatus?.action === "reconnect" ||
                                post.accountResults?.[account.id]?.error === "CREDENTIALS_ERROR" ||
                                failedPlatforms.some(
                                  (failure) =>
                                    failure.accountId === account.id && failure.error === "CREDENTIALS_ERROR",
                                )) &&
                              (post.accountResults?.[account.id]?.success === false ||
                                failedPlatforms.some((failure) => failure.accountId === account.id)),
                          )
                          .map((account) => (
                            <Button key={account.id} asChild variant="outline" size="sm">
                              <Link href={reconnectHref(account.id, `/posts/${id}/edit`)}>
                                <UiCopy
                                  source="Reconnect <part1></part1>"
                                  components={{
                                    part1: <>{getPlatformById(account.platform)?.name ?? account.platform}</>,
                                  }}
                                />
                              </Link>
                            </Button>
                          ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {readiness && (
              <>
                <DestinationSummary
                  saved
                  accounts={postAccounts}
                  options={preview.accountOptions}
                  overrides={preview.accountOverrides}
                  validation={readiness}
                  advancedHref={readOnly ? undefined : (id) => "/posts/" + post.id + "/edit/advanced/" + id}
                />
                <ComposerValidation
                  accounts={postAccounts}
                  errors={readiness.summary.errors}
                  warnings={readiness.summary.warnings}
                />
              </>
            )}
            {post.utm && (
              <div className="space-y-1 rounded-xl border border-border p-3 text-sm">
                <strong>{copy("Campaign links")}</strong>
                <p dir="ltr" className="wrap-anywhere">
                  {Object.entries(post.utm)
                    .map(([key, value]) => "utm_" + key + "=" + value)
                    .join(" · ")}
                </p>
                <p dir="auto" className="wrap-anywhere">
                  {tagged.message}
                </p>
              </div>
            )}
            {post.thread?.length ? (
              <p className="text-sm">
                {copy("Thread")} · {post.thread.length + 1}
              </p>
            ) : null}
            <PlatformPostPreview
              message={tagged.message}
              media={post.media}
              selectedAccounts={postAccounts}
              showSavedContentWithoutPreview={readOnly || isPublished}
              accountOptions={preview.accountOptions}
              accountOverrides={tagged.accountOverrides}
              thread={tagged.thread}
              quote={{ post: post.quotePostId ? quotePost : undefined, accounts }}
              accountSchedules={post.status === "scheduled" ? post.accountSchedules : undefined}
              byAccount={!!post.accountSchedules?.length}
              previewDate={
                post.status === "published" ? post.publishedAt : post.status === "scheduled" ? post.scheduledFor : null
              }
              pdfPreviewEnabled={hasFeature("BIGBANG")}
            />

            <DeliveryReceipts post={post} accounts={accounts} readOnly={readOnly} />
            <PublishedPostLinks post={post} accounts={postAccounts} />

            {(isScheduled || isDraft) && post.repostEnabled && (
              <p className="text-sm font-medium">
                {copy("Auto-repost")} · {copy("Delay in hours")} {post.repostDelayHours ?? 12}
              </p>
            )}
            {hasFeature("BIGBANG") && post.firstCommentEnabled && post.firstCommentText ? (
              <div className="rounded-2xl border border-border bg-card p-6 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="section-kicker !mb-0">
                    <span className="section-kicker-dot" />
                    <span className="section-kicker-label">{copy("First comment")}</span>
                  </div>
                  <Badge
                    variant={
                      post.firstCommentStatus === "failed"
                        ? "destructive"
                        : post.firstCommentStatus === "completed"
                          ? "default"
                          : "secondary"
                    }>
                    {post.firstCommentStatus === "completed"
                      ? copy("Posted")
                      : post.firstCommentStatus === "scheduled"
                        ? copy("Scheduled")
                        : post.firstCommentStatus === "pending"
                          ? copy("Posting...")
                          : post.firstCommentStatus === "failed"
                            ? copy("Failed")
                            : (post.firstCommentDelayMinutes ?? 0) > 0
                              ? copy("Delayed by {{minutes}} min", { minutes: post.firstCommentDelayMinutes ?? 0 })
                              : copy("Immediately with post")}
                  </Badge>
                </div>
                <div className="flex items-start gap-2.5">
                  <MessageSquarePlus className="h-4 w-4 shrink-0 text-primary mt-0.5" />
                  <p className="text-sm whitespace-pre-wrap text-foreground" dir="auto">
                    {post.firstCommentText}
                  </p>
                </div>
                {post.firstCommentStatus === "scheduled" && post.firstCommentDueAt ? (
                  <p className="text-xs text-muted-foreground">
                    {copy("Scheduled for {{date}}", {
                      date: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
                        new Date(post.firstCommentDueAt),
                      ),
                    })}
                  </p>
                ) : null}
                {post.firstCommentStatus === "completed" && post.firstCommentedAt ? (
                  <p className="text-xs text-muted-foreground">
                    {copy("Posted {{date}}", {
                      date: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
                        new Date(post.firstCommentedAt),
                      ),
                    })}
                  </p>
                ) : null}
                {post.firstCommentStatus === "failed" && post.firstCommentErrorMessage ? (
                  <p className="text-xs text-destructive">{post.firstCommentErrorMessage}</p>
                ) : null}
              </div>
            ) : null}

            {hasFeature("POST_ANALYTICS") &&
              (isPublished ||
                (isFailed && Object.values(post.accountResults ?? {}).some((result) => result.success))) && (
                <PostAnalyticsPanel postId={post.id} readOnly={readOnly} />
              )}

            <PostNote key={post.id} postId={post.id} readOnly={readOnly} />
            {/* Accounts */}
            <div className="rounded-2xl border border-border bg-card p-6">
              <div className="section-kicker">
                <span className="section-kicker-dot" />
                <span className="section-kicker-label">
                  {isPublished ? copy("Published to") : copy("Publishing to")}
                </span>
              </div>
              <div className="space-y-3 mt-2">
                {disconnectedPublications(post).map(({ platform, postId }, index) => (
                  <p key={postId ?? index} className="text-sm text-muted-foreground">
                    {getPlatformById(platform)?.name ?? platform} · {copy("Disconnected account")}
                  </p>
                ))}
                {postAccounts.map((account: ConnectedAccount) => {
                  const platformConfig = getPlatformById(account.platform);
                  const placement = post.accountOptions?.[account.id]?.placement;
                  const outcomes = post.accountResults?.[account.id]?.placementResults;
                  const accountMedia = post.accountOverrides?.[account.id]?.media ?? post.media ?? [];
                  const instagramPhoto = isInstagramPhoto(account.platform, accountMedia);
                  const regularLabel =
                    account.platform === "instagram" ? copy(instagramPhoto ? "Feed" : "Reel") : copy("Page video");
                  const bothLabel = instagramPhoto
                    ? copy("Feed and Story")
                    : account.platform === "instagram"
                      ? copy("Reel and Story")
                      : copy("Page video and Story");
                  return (
                    <div key={account.id} className="flex items-center gap-3">
                      <PlatformIconBadge platform={account.platform} className="size-7" iconClassName="text-xs" />
                      <div className="flex-1">
                        <div className="text-sm font-medium">
                          <bdi>{getAccountDisplayName(account)}</bdi>
                        </div>
                        <div className="font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground mt-0.5">
                          {platformConfig?.name}
                          {placement === "story"
                            ? ` · ${copy("Story only")}`
                            : placement === "both"
                              ? ` · ${bothLabel}`
                              : ""}
                        </div>
                        {accountScheduleTimes.has(account.id) ? (
                          <p className="mt-1 text-xs tabular-nums text-muted-foreground">
                            {copy("Scheduled for {{date}}", {
                              date: new Intl.DateTimeFormat(locale, {
                                weekday: "short",
                                year: "numeric",
                                month: "short",
                                day: "numeric",
                                hour: "numeric",
                                minute: "2-digit",
                              }).format(accountScheduleTimes.get(account.id)),
                            })}
                          </p>
                        ) : null}
                        {outcomes?.length ? (
                          <ul className="mt-1 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                            {outcomes.map((result) => (
                              <li key={result.placement}>
                                {result.placement === "story" ? copy("Story") : regularLabel}
                                {" · "}
                                {result.success
                                  ? copy("Posted")
                                  : needsReconciliation && isUncertainPostingResult(result)
                                    ? copy("Check status")
                                    : copy("Failed")}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </main>
      </div>

      {!post.workspaceReviewId && (isScheduled || isDraft) && (
        <SchedulePostDialog post={post} open={showScheduleDialog} onOpenChange={setShowScheduleDialog} />
      )}
    </>
  );
}
