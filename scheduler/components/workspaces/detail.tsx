import { useState } from "react";

import { ChevronDown, Circle, Clock, Link2, Paperclip, Pencil } from "lucide-react";

import { PostMetricsInline } from "@/components/analytics/post-metrics-inline";
import { SchedulePostDialogView } from "@/components/schedule-post-dialog-view";
import { Avatar, AvatarImage, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { UiCopy } from "@/components/ui-copy";
import { getPlatformName, normalizePlatformId } from "@/components/visual/platforms";
import { ScheduleButton, DeletePostAction } from "@/components/visual/post-actions";
import { AppLink, SectionLink as Link } from "@/components/visual/section-link";
import { reconnectHref } from "@/lib/accounts/reconnect-navigation";
import type { SourceCopy } from "@/lib/i18n/source-copy";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import type { Snapshot } from "@/lib/workspaces/contracts";
import { isGuest } from "@/lib/workspaces/guests";

import { WorkspacePreview } from "./preview";
import {
  memberLabel,
  canChangeDelivery,
  reviewActorLabel,
  displayDate,
  platformName,
  variantKey,
  workspacePostStatus,
  type Item,
  type Workspace,
  type Run,
} from "./types";
import { workspaceHref } from "./workspace-href";

const activity = (copy: SourceCopy): Record<string, string> => ({
  "publish requested": copy("Submitted"),
  "direct publish": copy("Direct publishing"),
  changes: copy("requested changes"),
  approved: copy("approved this version"),
  created: copy("created the post"),
  edited: copy("edited the post"),
  moved: copy("moved the post to"),
  submitted: copy("submitted a version for review"),
  superseded: copy("withdrew the review request"),
  "approval invalidated": copy("reopened the approved post"),
  "delivery removed": copy("removed a SimplePost delivery"),
  comment: copy("commented"),
  scheduled: copy("scheduled the approved version"),
  retried: copy("retried publishing"),
  "published natively": copy("recorded a previously published post"),
});

const reviewOutcomes = (copy: SourceCopy): Record<string, string> => ({
  approved: copy("Approved"),
  changes: copy("Changes requested"),
  superseded: copy("Withdrawn"),
});

const deliveryStatuses = (copy: SourceCopy): Record<string, string> => ({
  scheduled: copy("Scheduled"),
  pending: copy("Publishing"),
  published: copy("Published"),
  failed: copy("Failed"),
  partial: copy("Partially published"),
});

export function Content({ workspace: w, snapshot }: { workspace: Workspace; snapshot: Snapshot }) {
  const { copy } = useUiCopy();
  return (
    <div className="grid gap-3">
      <WorkspacePreview
        workspace={w}
        variants={snapshot.variants}
        date={snapshot.plannedAt ? new Date(snapshot.plannedAt) : undefined}
      />
      {snapshot.quotePostId ? (
        <p className="text-xs text-muted-foreground">
          {copy("Quote post")} ·{" "}
          {w.posts.find((post) =>
            post.reviews.some((review) => review.deliveries.some((delivery) => delivery.id === snapshot.quotePostId)),
          )?.title ?? snapshot.quotePostId}
        </p>
      ) : null}
      {snapshot.repost?.enabled ? (
        <p className="text-xs text-muted-foreground">
          {copy("Auto-repost")} · {snapshot.repost.delayHours}h
        </p>
      ) : null}
      {snapshot.variants.map((v) => (
        <div key={variantKey(v)} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">{platformName[v.platform]}</span>
          <span className="min-w-0 wrap-anywhere">
            {[v.destination?.label ?? copy("No account selected"), ...Object.values(v.options)].join(" · ")}
          </span>
          {v.fileIds.map((id) => {
            const file = w.files.find((f) => f.id === id);
            return (
              file && (
                <AppLink
                  className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md border border-border px-2 py-1 hover:bg-secondary hover:text-foreground"
                  key={id}
                  href={`/api/v1/workspaces/${w.id}/files/${id}`}
                  download={file.filename}>
                  <Paperclip className="size-3 shrink-0" aria-hidden />
                  <span className="truncate">{file.filename}</span>
                </AppLink>
              )
            );
          })}
        </div>
      ))}
    </div>
  );
}

export function PostDetail({
  workspace: w,
  post: p,
  run,
  edit,
  queue = false,
  shareAction,
  renderPicker,
  readOnly = false,
}: {
  workspace: Workspace;
  post: Item;
  run: Run;
  edit: () => void;
  queue?: boolean;
  shareAction?: React.ReactNode;
  renderPicker?: React.ComponentProps<typeof SchedulePostDialogView>["renderPicker"];
  readOnly?: boolean;
}) {
  const { copy, locale } = useUiCopy();
  const confirm = useConfirm();
  const [feedback, setFeedback] = useState("");
  const [requesting, setRequesting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [busy, setBusy] = useState(false);
  const review = p.reviews.find((r) => r.id === p.currentReviewId);
  const state = w.states.find((s) => s.id === p.stateId)!;
  const editor = !readOnly && w.member.role !== "Viewer";
  const pending = state.kind === "review" && review && !review.outcome;
  const reviewToDecide = !readOnly && w.member.approver && pending ? review : undefined;

  const snapshot = queue && review ? review.snapshot : p;
  const ownsConnections = w.member.role === "Admin";
  const { label, missingPlatforms, timePassed } = workspacePostStatus(w, p, snapshot, copy);
  const hasDestinations = missingPlatforms.length === 0;
  const needsConnection = missingPlatforms.some(
    (platform) => !w.accounts.some((account) => normalizePlatformId(account.platform) === platform),
  );
  const missingNames = missingPlatforms.map((platform) => platformName[platform]).join(", ");
  const publishable = hasDestinations && !timePassed;
  const canSubmit =
    !readOnly &&
    (editor || w.member.approver) &&
    !p.deliveredAt &&
    !pending &&
    state.kind !== "approved" &&
    publishable;
  const canSchedule = editor || (!readOnly && w.member.approver);
  const deliveries = review?.deliveries ?? [];
  const failed = state.kind === "approved" && deliveries.some((delivery) => delivery.status === "failed");
  // A retry never reaches an account whose result is unknown or that was disconnected.
  const retryable =
    failed &&
    deliveries.some(
      (delivery) =>
        delivery.status === "failed" &&
        (!delivery.accounts.some((account) => account.unknown || account.disconnected) ||
          delivery.accounts.some((account) => !account.success && !account.unknown && !account.disconnected)),
    );
  const canReset = canChangeDelivery(p);
  const approver = !readOnly && w.member.approver;
  const draft = w.states.find((s) => s.kind === "draft");
  return (
    <article className="@container min-w-0 space-y-5 rounded-2xl border border-border bg-card p-4 sm:p-6">
      <header className="space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="min-w-0 space-y-2">
            <Badge variant="secondary">{label}</Badge>
          </div>
          {(editor || (approver && canReset)) && (
            <div className="flex flex-wrap gap-1">
              {editor && shareAction}
              {canReset && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    if (state.kind === "approved")
                      confirm(copy("Changing the content, destination, or planned time requires a new review."), edit);
                    else edit();
                  }}>
                  <Pencil aria-hidden /> {copy("Edit post")}
                </Button>
              )}
              {approver && canReset && draft && state.kind !== "draft" && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await run({ action: "move", postId: p.id, revision: p.revision, stateId: draft.id });
                    } finally {
                      setBusy(false);
                    }
                  }}>
                  {copy("Move back to draft")}
                </Button>
              )}
              {editor && canReset && (
                <DeletePostAction
                  open={deleting}
                  onOpenChange={setDeleting}
                  isDraft={state.kind === "draft"}
                  busy={busy}
                  onDelete={async () => {
                    setBusy(true);
                    try {
                      await run({ action: "deletePost", postId: p.id, revision: p.revision });
                    } finally {
                      setBusy(false);
                    }
                  }}
                />
              )}
            </div>
          )}
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground [&_b]:font-medium [&_b]:text-foreground">
          <span>
            {copy("Planned")}{" "}
            <b>{snapshot.plannedAt ? displayDate(snapshot.plannedAt, locale) : copy("Unscheduled")}</b>
          </span>
          <span>
            {copy("Owner")} <b>{memberLabel(w.members, p.ownerId, copy)}</b>
          </span>
          <span>
            {copy("Review deadline")} <b>{p.dueAt ? displayDate(p.dueAt, locale) : copy("No deadline")}</b>
          </span>
          {p.dueAt && new Date(p.dueAt) < new Date() && state.kind !== "approved" && !p.deliveredAt && (
            <Badge variant="destructive">{copy("Overdue")}</Badge>
          )}
          {review && (
            <span>
              {copy("Review version")} <b>{p.reviews.length - p.reviews.indexOf(review)}</b>
            </span>
          )}
        </div>
      </header>
      {!p.deliveredAt && !publishable && (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border p-3.5 sm:p-4">
          <div className="flex min-w-0 items-start gap-2.5">
            {hasDestinations ? (
              <Clock className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
            ) : (
              <Link2 className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
            )}
            <div className="min-w-0">
              <h3 className="text-sm font-semibold">
                {hasDestinations ? copy("Planned time has passed") : copy("Workspace account needed")}
              </h3>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {hasDestinations
                  ? editor
                    ? copy("Choose a future publication time to continue.")
                    : copy("An editor needs to set a new publication time.")
                  : copy("A connected workspace account must be selected for {{platforms}}.", {
                      platforms: missingNames,
                    })}
              </p>
            </div>
          </div>
          {!hasDestinations && needsConnection && ownsConnections ? (
            <Button size="sm" variant="outline" asChild>
              <Link href={workspaceHref("/accounts", w.id)}>{copy("Open Accounts")}</Link>
            </Button>
          ) : (
            editor && (
              <Button size="sm" variant="outline" onClick={edit}>
                {hasDestinations ? copy("Edit planned time") : copy("Edit destinations")}
              </Button>
            )
          )}
        </section>
      )}
      {reviewToDecide && (
        <section className="rounded-xl border border-border bg-secondary/40 p-3.5 sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">{copy("Review decision")}</h3>
            {!requesting && (
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={() => setRequesting(true)}>
                  {copy("Request changes")}
                </Button>
                <Button
                  size="sm"
                  disabled={!publishable}
                  onClick={() => {
                    const approve = () =>
                      void run({
                        action: "decide",
                        postId: p.id,
                        reviewId: reviewToDecide.id,
                        outcome: "approved",
                        body: "",
                      });
                    if (reviewToDecide.requestedBy === w.member.userId)
                      confirm(copy("Approve your own post?"), approve);
                    else approve();
                  }}>
                  {copy("Approve")}
                </Button>
              </div>
            )}
          </div>
          {requesting && (
            <form
              className="mt-3 space-y-3"
              onSubmit={async (e) => {
                e.preventDefault();
                if (
                  await run({
                    action: "decide",
                    postId: p.id,
                    reviewId: reviewToDecide.id,
                    outcome: "changes",
                    body: feedback,
                  })
                ) {
                  setFeedback("");
                  setRequesting(false);
                }
              }}>
              <Label className="min-w-0 flex-col items-stretch">
                {copy("Requested changes")}
                <Textarea
                  autoFocus
                  required
                  value={feedback}
                  maxLength={4000}
                  onChange={(e) => setFeedback(e.target.value)}
                />
              </Label>
              <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" variant="ghost" size="sm" onClick={() => setRequesting(false)}>
                  {copy("Cancel")}
                </Button>
                <Button size="sm" type="submit" disabled={!feedback.trim()}>
                  {copy("Send change request")}
                </Button>
              </div>
            </form>
          )}
        </section>
      )}
      {pending && !reviewToDecide && publishable && (
        <p className="text-sm text-muted-foreground">{copy("Waiting for an approver to review this version.")}</p>
      )}
      {canSubmit && (
        <div className="flex flex-wrap justify-end gap-2">
          {editor && (
            <Button
              variant="default"
              size="sm"
              onClick={() => void run({ action: "submit", postId: p.id, revision: p.revision })}>
              {copy("Submit for review")}
            </Button>
          )}
          {w.member.approver && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                confirm(
                  copy("Approve without review?"),
                  () => void run({ action: "approve", postId: p.id, revision: p.revision }),
                );
              }}>
              {copy("Approve")}
            </Button>
          )}
        </div>
      )}
      {!p.deliveredAt && state.kind === "approved" && review && publishable && (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-secondary/40 p-4">
          <h3 className="text-sm font-semibold">
            {p.plannedAt ? copy("Failed to schedule post.") : copy("Choose a future publication time to continue.")}
          </h3>
          {canSchedule &&
            (p.plannedAt ? (
              <Button size="sm" onClick={() => void run({ action: "release", postId: p.id, reviewId: review.id })}>
                {copy("Retry")}
              </Button>
            ) : (
              <>
                <ScheduleButton onClick={() => setScheduling(true)} />
                {w.member.approver && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      confirm(
                        copy("Post Now") + "?",
                        () => void run({ action: "release", postId: p.id, reviewId: review.id, immediate: true }),
                      );
                    }}>
                    {copy("Post Now")}
                  </Button>
                )}
                <SchedulePostDialogView
                  approved
                  renderPicker={renderPicker}
                  open={scheduling}
                  onOpenChange={setScheduling}
                  busy={busy}
                  onSchedule={async (date) => {
                    setBusy(true);
                    try {
                      return await run({
                        action: "release",
                        postId: p.id,
                        reviewId: review.id,
                        plannedAt: date.toISOString(),
                      });
                    } finally {
                      setBusy(false);
                    }
                  }}
                />
              </>
            ))}
        </section>
      )}
      {p.deliveredAt && deliveries.length > 0 && (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {deliveries.map((delivery) => {
            return (
              <li key={delivery.id} className="space-y-2 px-3.5 py-2.5">
                {delivery.accounts.length === 0 && (
                  <Badge variant="secondary">{deliveryStatuses(copy)[delivery.status] ?? delivery.status}</Badge>
                )}
                {delivery.accounts.map((account, i) => {
                  const status = account.success === false ? "failed" : account.success ? "published" : delivery.status;
                  return (
                    <div key={account.id ?? i} className="flex flex-wrap items-center gap-2 text-sm">
                      <bdi className="font-medium wrap-anywhere">
                        {getPlatformName(account.platform)} · {account.username || account.displayName}
                      </bdi>
                      <Badge variant="secondary">
                        {status === "published" &&
                        account.platform === "tiktok" &&
                        !account.publicationConfirmed &&
                        !account.postUrl
                          ? copy("Submitted")
                          : (deliveryStatuses(copy)[status] ?? status)}
                      </Badge>
                      {account.completedAt && (
                        <span className="text-muted-foreground">{displayDate(account.completedAt, locale)}</span>
                      )}
                      {account.postUrl && (
                        <a className="underline" target="_blank" rel="noopener noreferrer" href={account.postUrl}>
                          {copy("View post")}
                        </a>
                      )}
                      {status === "published" &&
                        (account.analytics?.hasData ? (
                          <PostMetricsInline analytics={account.analytics} />
                        ) : (
                          <span className="text-xs text-muted-foreground">
                            {copy("Analytics")} · {copy("No data yet")}
                          </span>
                        ))}
                      {account.message && (
                        <p className="basis-full text-destructive wrap-anywhere">
                          {account.disconnected
                            ? copy("This account was disconnected, so nothing was sent to it.")
                            : account.message}
                        </p>
                      )}
                      {account.reconnect && account.id && ownsConnections && !readOnly && (
                        <Button size="sm" variant="outline" asChild>
                          <Link href={reconnectHref(account.id, workspaceHref("/posts/" + p.id, w.id), w.id)}>
                            <UiCopy
                              source="Reconnect <part1></part1>"
                              components={{ part1: <>{getPlatformName(account.platform)}</> }}
                            />
                          </Link>
                        </Button>
                      )}
                    </div>
                  );
                })}
                {delivery.status === "failed" &&
                  delivery.errorMessage &&
                  !delivery.accounts.some((account) => account.message) && (
                    <p className="basis-full text-sm text-destructive wrap-anywhere">{delivery.errorMessage}</p>
                  )}
              </li>
            );
          })}
          {retryable && approver && review && (
            <li className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
              <p className="min-w-0 flex-1 text-sm text-muted-foreground">
                {copy("Only accounts that failed are tried again.")}
              </p>
              <Button
                size="sm"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await run({ action: "retry", postId: p.id, reviewId: review.id });
                  } finally {
                    setBusy(false);
                  }
                }}>
                {busy ? copy("Publishing") : copy("Retry")}
              </Button>
            </li>
          )}
        </ul>
      )}
      <div className="grid items-start gap-5 @min-[52rem]:grid-cols-[minmax(0,1fr)_20rem]">
        <Content workspace={w} snapshot={snapshot} />
        <PostDiscussion
          members={w.members}
          post={p}
          run={run}
          canComment={editor || (!readOnly && w.member.approver)}
        />
      </div>
      {p.reviews.length > 0 && (
        <section className="space-y-3">
          <h3 className="text-sm font-semibold">{copy("Review history")}</h3>
          <div className="space-y-2">
            {p.reviews.map((r, i) => (
              <details key={r.id} className="group min-w-0 rounded-xl border border-border text-sm">
                <summary className="flex cursor-pointer list-none items-center gap-3 rounded-xl px-3.5 py-2.5 hover:bg-secondary/60 focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1.5">
                    <span className="font-medium">
                      {copy("Version {{number, number}}", { number: p.reviews.length - i })}
                    </span>
                    <Badge variant="secondary">
                      {p.events.some((event) => event.reviewId === r.id && event.kind === "direct publish")
                        ? copy("Direct publishing")
                        : r.outcome === "approved" && r.decidedBy === r.requestedBy && !isGuest(r.decidedBy)
                          ? copy("Self-approved")
                          : (r.outcome && reviewOutcomes(copy)[r.outcome]) || copy("Awaiting decision")}
                    </Badge>
                    {/* A guest who approves a draft directly never submitted it. */}
                    {!isGuest(r.requestedBy) && (
                      <span className="text-xs text-muted-foreground wrap-anywhere">
                        {copy("Submitted")} · {reviewActorLabel(w, p, r.requestedBy, copy)} ·{" "}
                        <time dateTime={r.requestedAt}>{displayDate(r.requestedAt, locale)}</time>
                      </span>
                    )}
                    {r.decidedBy && (
                      <span className="text-xs text-muted-foreground wrap-anywhere">
                        {copy("Last decision")} · {reviewActorLabel(w, p, r.decidedBy, copy)}{" "}
                        {r.decidedAt && <time dateTime={r.decidedAt}> · {displayDate(r.decidedAt, locale)}</time>}
                      </span>
                    )}
                  </div>
                  <ChevronDown
                    className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none"
                    aria-hidden
                  />
                </summary>
                <div className="space-y-2 border-t border-border px-3.5 py-3">
                  <p className="text-xs text-muted-foreground">
                    {copy("Planned")}{" "}
                    {r.snapshot.plannedAt ? displayDate(r.snapshot.plannedAt, locale) : copy("Unscheduled")}
                  </p>
                  <Content workspace={w} snapshot={r.snapshot} />
                </div>
              </details>
            ))}
          </div>
        </section>
      )}
    </article>
  );
}

function PostDiscussion({
  members,
  post,
  run,
  canComment,
}: {
  members: Workspace["members"];
  post: Item;
  run: Run;
  canComment: boolean;
}) {
  const { copy } = useUiCopy();
  const [comment, setComment] = useState("");
  const discussion = post.events.filter(
    (event) => event.kind === "comment" || (event.kind === "changes" && event.body),
  );
  const log = post.events.filter((event) => event.kind !== "comment");
  return (
    <aside className="min-w-0 space-y-4 border-t border-border pt-4 @min-[52rem]:border-s @min-[52rem]:border-t-0 @min-[52rem]:ps-4 @min-[52rem]:pt-0">
      {(discussion.length > 0 || canComment) && (
        <section className="space-y-3">
          <h3 className="text-sm font-semibold">{copy("Discussion")}</h3>
          {discussion.length > 0 && <PostEvents reviews={post.reviews} events={discussion} members={members} />}
          {canComment && (
            <form
              className="min-w-0 rounded-xl border border-border bg-input/35 p-1 focus-within:border-ring/60"
              onSubmit={async (e) => {
                e.preventDefault();
                if (await run({ action: "comment", postId: post.id, body: comment })) setComment("");
              }}>
              <Textarea
                required
                aria-label={copy("Add a comment")}
                placeholder={copy("Add a comment…")}
                maxLength={4000}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                className="min-h-12 resize-none border-0 bg-transparent focus-visible:ring-1"
              />
              <div className="flex justify-end px-1 pt-1 pb-1">
                <Button type="submit" variant="secondary" size="sm" disabled={!comment.trim()} className="h-8 text-xs">
                  {copy("Post comment")}
                </Button>
              </div>
            </form>
          )}
        </section>
      )}
      {log.length > 0 && (
        <details className="group rounded-xl border border-border">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-xl px-3.5 py-2.5 text-sm font-medium hover:bg-secondary/60 focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
            {copy("Activity")}
            <ChevronDown className="size-4 text-muted-foreground group-open:rotate-180" aria-hidden />
          </summary>
          <div className="border-t border-border px-3.5 py-3">
            <PostEvents reviews={post.reviews} events={log} members={members} />
          </div>
        </details>
      )}
    </aside>
  );
}

function PostEvents({
  events,
  members,
  reviews,
}: {
  members?: Workspace["members"];
  events: Item["events"];
  reviews: Item["reviews"];
}) {
  const versions = new Map(reviews.map((review, index) => [review.id, reviews.length - index]));
  const { copy, locale } = useUiCopy();
  const labels = activity(copy);
  return (
    <ol className="relative space-y-3 before:absolute before:start-3 before:top-3 before:bottom-3 before:w-px before:bg-border">
      {events.map((event) => (
        <li key={event.id} className="relative flex items-start gap-2.5">
          {members ? (
            <Avatar className="size-7">
              <AvatarImage alt="" src={members.find((m) => m.userId === event.actorId)?.user.image ?? undefined} />
              <AvatarFallback className="text-xs">
                {(event.actorName.trim() || memberLabel(members, event.actorId, copy)).slice(0, 1).toUpperCase()}
              </AvatarFallback>
            </Avatar>
          ) : (
            <span className="grid size-6 shrink-0 place-items-center rounded-full border border-border bg-card text-muted-foreground">
              <Circle className="size-1.5 fill-current" aria-hidden />
            </span>
          )}
          <div className="min-w-0 pt-0.5 text-sm wrap-anywhere">
            <p>
              <strong className="font-medium">
                {event.actorName.trim() || memberLabel(members ?? [], event.actorId, copy)}
              </strong>{" "}
              <span className="text-muted-foreground">{labels[event.kind] ?? event.kind}</span>
              {event.reviewId && versions.has(event.reviewId) && (
                <span className="text-xs text-muted-foreground">
                  {" "}
                  · {copy("Version {{number, number}}", { number: versions.get(event.reviewId)! })}
                </span>
              )}
            </p>
            <time dateTime={event.createdAt} className="block text-xs text-muted-foreground">
              {displayDate(event.createdAt, locale)}
            </time>
            {event.body && <p className="mt-1 whitespace-pre-wrap">{event.body}</p>}
          </div>
        </li>
      ))}
    </ol>
  );
}
