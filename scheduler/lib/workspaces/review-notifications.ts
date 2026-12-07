import { env } from "@/lib/env";
import { createLogger, serializeError } from "@/lib/logger";
import { recordWorkspaceReviewDecision } from "@/lib/observability/telemetry";
import { prisma } from "@/lib/prisma";
import { escapeHtml, renderEmailLayout } from "@/lib/resend/email-layout";
import { sendNotificationEmail } from "@/lib/resend/notification-email";

import type { TeamEvent } from "@prisma/client";

const log = createLogger("workspaces:review-notifications");

export const REVIEW_EMAIL_KINDS = ["submitted", "approved", "changes", "comment"] as const;
type ReviewEmailKind = (typeof REVIEW_EMAIL_KINDS)[number];
// Only events from the request that just ran are emailed; anything older stays in the activity feed.
const RECENT_MS = 15 * 60_000;

type Recipient = { userId: string; email: string };
type Context = {
  kind: ReviewEmailKind;
  actorName: string;
  body: string;
  workspaceName: string;
  postTitle: string;
  postUrl: string;
  settingsUrl: string;
  isOwner: boolean;
};

function oneLine(value: string) {
  return value.replaceAll(/[\r\n]+/g, " ").trim();
}

export function reviewEmailUrls(workspaceId: string, postId: string) {
  const post = new URL(`/posts/${encodeURIComponent(postId)}`, env.NEXT_PUBLIC_APP_URL);
  post.searchParams.set("workspace", workspaceId);
  const settings = new URL("/workspaces/settings", env.NEXT_PUBLIC_APP_URL);
  settings.searchParams.set("workspace", workspaceId);
  settings.hash = "notifications";
  return { postUrl: post.href, settingsUrl: settings.href };
}

export function renderReviewEmail(context: Context) {
  const title = oneLine(context.postTitle);
  const actor = oneLine(context.actorName) || "A workspace member";
  const workspace = oneLine(context.workspaceName);
  const { subject, summary } = (() => {
    switch (context.kind) {
      case "submitted": {
        return {
          subject: `Review requested: ${title}`,
          summary: `${actor} submitted “${title}” in ${workspace} for approval.`,
        };
      }
      case "approved": {
        return {
          subject: `Approved: ${title}`,
          summary: context.isOwner
            ? `${actor} approved “${title}” in ${workspace}. As the workspace owner, you can now schedule the approved version.`
            : `${actor} approved “${title}” in ${workspace}.`,
        };
      }
      case "changes": {
        return {
          subject: `Changes requested: ${title}`,
          summary: `${actor} requested changes to “${title}” in ${workspace}.`,
        };
      }
      case "comment": {
        return { subject: `New comment on ${title}`, summary: `${actor} commented on “${title}” in ${workspace}.` };
      }
    }
  })();
  const footer = `You receive this because you are a member of ${workspace}. Turn off review emails for this workspace: ${context.settingsUrl}`;
  const quote = context.body.trim();
  return {
    subject,
    text: [subject, summary, ...(quote ? [`“${quote}”`] : []), `Open post: ${context.postUrl}`, footer].join("\n\n"),
    html: renderEmailLayout({
      appUrl: env.NEXT_PUBLIC_APP_URL,
      title: subject,
      preheader: summary,
      bodyHtml: `<h1 style="margin:0;font-size:25px">${escapeHtml(subject)}</h1>
<p style="line-height:1.6;color:#b7b7b7">${escapeHtml(summary)}</p>${
        quote
          ? `
<blockquote style="margin:0 0 20px;padding:0 0 0 12px;border-left:3px solid #3a3a3a;line-height:1.6;color:#f5f5f5;white-space:pre-wrap">${escapeHtml(quote)}</blockquote>`
          : ""
      }
<a style="display:inline-block;padding:12px 18px;color:#111;background:#c6f432;border-radius:8px;text-decoration:none;font-weight:600" href="${escapeHtml(context.postUrl)}">Open post</a>
<p style="margin:28px 0 0;font-size:12px;line-height:1.6;color:#858585">You receive this because you are a member of ${escapeHtml(workspace)}. <a style="color:#b7b7b7" href="${escapeHtml(context.settingsUrl)}">Turn off review emails for this workspace</a>.</p>`,
    }),
  };
}

/**
 * Who hears about an event. Approvers learn about submissions; the person who
 * submitted, the post's owner and (for approvals) the workspace owner who
 * schedules learn about decisions; comments reach everyone already involved.
 */
export function reviewEmailRecipientIds(input: {
  kind: ReviewEmailKind;
  actorId: string;
  approverIds: string[];
  creatorId: string;
  ownerId: string | null;
  requestedBy: string | null;
  inReview: boolean;
  participantIds: string[];
}) {
  const ids = new Set<string>();
  const add = (id: string | null) => id && ids.add(id);
  if (input.kind === "submitted") for (const id of input.approverIds) add(id);
  if (input.kind === "approved" || input.kind === "changes") {
    add(input.requestedBy);
    add(input.ownerId);
    if (input.kind === "approved") add(input.creatorId);
  }
  if (input.kind === "comment") {
    add(input.requestedBy);
    add(input.ownerId);
    for (const id of input.participantIds) add(id);
    if (input.inReview) for (const id of input.approverIds) add(id);
  }
  ids.delete(input.actorId);
  return [...ids];
}

async function deliver(workspaceId: string, event: TeamEvent & { kind: ReviewEmailKind }) {
  const post = await prisma.teamPost.findFirst({
    where: { id: event.postId, workspaceId },
    select: {
      id: true,
      title: true,
      ownerId: true,
      state: { select: { kind: true } },
      workspace: {
        select: {
          name: true,
          creatorId: true,
          members: {
            select: {
              userId: true,
              approver: true,
              reviewEmails: true,
              user: { select: { email: true, emailVerified: true } },
            },
          },
        },
      },
      events: { where: { kind: { in: [...REVIEW_EMAIL_KINDS] } }, select: { actorId: true } },
    },
  });
  if (!post) return 0;
  const review = event.reviewId
    ? await prisma.teamReview.findFirst({
        where: { id: event.reviewId, postId: post.id },
        select: { requestedBy: true, requestedAt: true, decidedAt: true },
      })
    : null;
  if ((event.kind === "approved" || event.kind === "changes") && review?.decidedAt)
    recordWorkspaceReviewDecision(event.kind, review.requestedAt, review.decidedAt);

  const members = post.workspace.members;
  const ids = reviewEmailRecipientIds({
    kind: event.kind,
    actorId: event.actorId,
    approverIds: members.filter((member) => member.approver).map((member) => member.userId),
    creatorId: post.workspace.creatorId,
    ownerId: post.ownerId,
    requestedBy: review?.requestedBy ?? null,
    inReview: post.state.kind === "review",
    participantIds: post.events.map((item) => item.actorId),
  });
  // Decisions check current membership, and each member can opt out per workspace.
  const recipients: Recipient[] = members
    .filter((member) => ids.includes(member.userId) && member.reviewEmails && member.user.emailVerified)
    .map((member) => ({ userId: member.userId, email: member.user.email }));
  const { postUrl, settingsUrl } = reviewEmailUrls(workspaceId, post.id);
  const results = await Promise.allSettled(
    recipients.map((recipient) =>
      sendNotificationEmail(
        {
          from: env.RESEND_FROM_ADDRESS,
          to: recipient.email,
          ...renderReviewEmail({
            kind: event.kind,
            actorName: event.actorName,
            body: event.body,
            workspaceName: post.workspace.name,
            postTitle: post.title,
            postUrl,
            settingsUrl,
            isOwner: recipient.userId === post.workspace.creatorId,
          }),
        },
        `workspace-review/${event.id}/${recipient.userId}`,
      ),
    ),
  );
  const failed = results.filter((result) => result.status === "rejected");
  if (failed.length > 0)
    log.warn(
      { eventId: event.id, failed: failed.length, err: serializeError((failed[0] as PromiseRejectedResult).reason) },
      "Workspace review email failed",
    );
  return results.length - failed.length;
}

/**
 * Email the members concerned by a post's new submit, decision and comment
 * events. Each event is claimed before sending, so retries and concurrent
 * requests never email it twice; a provider failure is logged, not retried,
 * like workspace invitations. The command itself has already committed.
 */
export async function notifyReviewActivity(workspaceId: string, postId: string): Promise<number> {
  try {
    const events = await prisma.teamEvent.findMany({
      where: {
        postId,
        kind: { in: [...REVIEW_EMAIL_KINDS] },
        notifiedAt: null,
        createdAt: { gte: new Date(Date.now() - RECENT_MS) },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 20,
    });
    let sent = 0;
    for (const event of events) {
      const claimed = await prisma.teamEvent.updateMany({
        where: { id: event.id, notifiedAt: null },
        data: { notifiedAt: new Date() },
      });
      if (claimed.count === 0) continue;
      sent += await deliver(workspaceId, event as TeamEvent & { kind: ReviewEmailKind });
    }
    return sent;
  } catch (error) {
    log.warn({ err: serializeError(error), postId }, "Workspace review emails failed");
    return 0;
  }
}
