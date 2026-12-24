import { generateFileKey, S3MediaUploader, uploadFromBuffer } from "@simple-post/sdk";

import { assertCanCreatePost, lockUserForQuota, toBillingSocialAccounts } from "@/lib/billing/subscriptions";
import { PostsModel } from "@/lib/db";
import { serverMessage } from "@/lib/i18n/server";
import { joinedValidationMessages } from "@/lib/i18n/validation-display";
import { tagPostContent } from "@/lib/link-utm/apply";
import { normalizeLinkUtm } from "@/lib/link-utm/schema";
import { getCredentialIssuesForPublishTime } from "@/lib/oauth/credential-health";
import { publishWorkspacePostNow } from "@/lib/posting/scheduled-dispatcher";
import { longestThreadLength } from "@/lib/posting/thread-length";
import { prisma } from "@/lib/prisma";
import { validateQuoteSource } from "@/lib/quote/source";
import { BadRequestError, ConflictError, NotFoundError } from "@/lib/utils/errors";
import { queueStorageDeletion } from "@/lib/utils/storage-lifecycle";
import { validatePostForAccounts } from "@/lib/validation/sdk-validation";
import type { AccountOptionsMap, AccountOverridesMap, MediaFile } from "@/types";

import { authorize, lockWorkspace, membership, type Tx } from "./access";
import { requireWorkspaceDestinations } from "./connections";
import { snapshotSchema, type Actor } from "./contracts";
import { fileRange, fileStream, releaseFile } from "./files";
import { recordEvent } from "./posts";

async function approved(
  tx: Tx,
  actor: Actor,
  workspaceId: string,
  postId: string,
  reviewId: string,
  immediate = false,
) {
  const member = await membership(tx, workspaceId, actor.id);
  const post = await tx.teamPost.findFirst({
    where: { id: postId, workspaceId },
    include: { state: true, workspace: { select: { creatorId: true } } },
  });
  if (!post) throw new NotFoundError(serverMessage("Post not found"));
  const review = await tx.teamReview.findFirst({ where: { id: reviewId, postId, outcome: "approved" } });
  if (!review || post.currentReviewId !== review.id || post.state.kind !== "approved")
    throw new ConflictError(serverMessage("Approve the current version before releasing it"));
  const content = snapshotSchema.parse(review.snapshot);
  if (immediate) {
    authorize(member, "approve");
    if (content.plannedAt)
      throw new ConflictError(serverMessage("Choose a future publication time before continuing."));
  }
  authorize(member, "editPost");
  return { post, content };
}

async function checkAlreadyReleased(tx: Tx, reviewId: string, content: ReturnType<typeof snapshotSchema.parse>) {
  if (
    content.variants.some((variant) => variant.accountId) &&
    !(await tx.post.count({ where: { workspaceReviewId: reviewId } }))
  ) {
    throw new ConflictError(serverMessage("This delivery was canceled. Create a new draft to schedule it again."));
  }
}

/** Schedules a post that was approved with a planned time. Posts without one wait for a member to choose it. */
export async function releasePlanned(
  actor: Actor,
  workspaceId: string,
  postId: string,
  reviewId: string,
  recordedBy?: Pick<Actor, "id" | "name">,
) {
  const planned = await prisma.teamPost.findFirst({
    where: { id: postId, workspaceId, currentReviewId: reviewId, plannedAt: { not: null }, deliveredAt: null },
    select: { id: true },
  });
  if (planned) await release(actor, workspaceId, postId, reviewId, undefined, false, recordedBy);
}

/** The actor's membership authorizes the release. A guest has none, so the event can name someone else. */
export async function release(
  actor: Actor,
  workspaceId: string,
  postId: string,
  reviewId: string,
  plannedAt?: string,
  immediate = false,
  recordedBy: Pick<Actor, "id" | "name"> = actor,
) {
  const { post, content } = await prisma.$transaction((tx) =>
    approved(tx, actor, workspaceId, postId, reviewId, immediate),
  );
  if (post.deliveredAt) return checkAlreadyReleased(prisma, reviewId, content);
  const ownerId = post.workspace.creatorId;
  const time = immediate ? new Date().toISOString() : (content.plannedAt ?? plannedAt);
  if (!time) throw new BadRequestError(serverMessage("Choose a future publication time before continuing."));
  if (!immediate) content.plannedAt = time;
  // Avoid media uploads and provider checks when the owner cannot schedule.
  await assertCanCreatePost(ownerId);
  const destinations = await requireWorkspaceDestinations(prisma, workspaceId, ownerId, content);
  const scheduledFor = new Date(time);
  await validateQuoteSource({
    userId: ownerId,
    workspaceId,
    quotePostId: content.quotePostId ?? undefined,
    postingMode: immediate ? "now" : "schedule",
    scheduledFor: immediate ? null : scheduledFor,
  });
  const uploaded = new Map<string, MediaFile>();
  let uploader: S3MediaUploader | undefined;
  async function upload(fileId: string): Promise<MediaFile> {
    const prior = uploaded.get(fileId);
    if (prior) return prior;
    const file = await releaseFile(workspaceId, fileId);
    const key = generateFileKey(ownerId, file.filename);
    const url = file.legacy
      ? await uploadFromBuffer(await fileRange(file, 0, file.size), key, file.mime)
      : await (uploader ??= new S3MediaUploader()).uploadStream(fileStream(file), key, file.mime, {
          timeoutMs: 10 * 60_000,
        });
    await prisma.$transaction((tx) => queueStorageDeletion(tx, ownerId, url));
    let mediaType: "image" | "video" | "document" = "image";
    if (file.mime.startsWith("video/")) {
      mediaType = "video";
    } else if (file.mime === "application/pdf") {
      mediaType = "document";
    }
    const media: MediaFile = {
      id: file.id,
      url,
      type: mediaType,
      filename: file.filename,
      size: file.size,
      contentType: file.mime,
    };
    uploaded.set(fileId, media);
    return media;
  }
  const accountOptions: AccountOptionsMap = {};
  const accountOverrides: AccountOverridesMap = {};
  const accountIds = destinations.map(({ accountId }) => accountId);
  for (const { variant, accountId } of destinations) {
    const media = [];
    for (const fileId of variant.fileIds) media.push(await upload(fileId));
    const thread = [];
    for (const segment of variant.thread ?? []) {
      const segmentMedia = [];
      for (const fileId of segment.fileIds) segmentMedia.push(await upload(fileId));
      thread.push({ message: segment.message, media: segmentMedia });
    }
    const thumbnail = variant.thumbnailFileId ? await releaseFile(workspaceId, variant.thumbnailFileId) : undefined;
    if (thumbnail && (!["image/jpeg", "image/png"].includes(thumbnail.mime) || thumbnail.size > 2 * 1024 * 1024))
      throw new BadRequestError(serverMessage("Invalid content type"));
    const thumbnailMedia = thumbnail ? await upload(thumbnail.id) : undefined;
    accountOptions[accountId] = thumbnailMedia
      ? { ...variant.options, thumbnailUrl: thumbnailMedia.url }
      : variant.options;
    accountOverrides[accountId] = { message: variant.caption, media, thread };
  }
  const utm = normalizeLinkUtm(content.utm);
  const params = {
    userId: ownerId,
    workspaceId,
    message: content.variants[0].caption,
    accountIds,
    media: [],
    accountOptions,
    accountOverrides,
  };
  const tagged = tagPostContent(params, utm);
  const validation = await validatePostForAccounts({
    ...params,
    message: tagged.message,
    accountOverrides: tagged.accountOverrides,
  });
  if (!validation.summary.isValid) throw new BadRequestError(validation.summary.errors.map((e) => e.message).join(" "));
  const issues = await getCredentialIssuesForPublishTime({ userId: ownerId, accountIds, publishAt: scheduledFor });
  if (issues.length > 0) throw new BadRequestError(joinedValidationMessages(issues, " "));
  const deliveryId = await prisma.$transaction(async (tx) => {
    // Billing always locks the creator first. Uploads and platform checks run outside both locks.
    await lockUserForQuota(tx, ownerId);
    await lockWorkspace(tx, workspaceId);
    const current = await approved(tx, actor, workspaceId, postId, reviewId, immediate);
    if (current.post.deliveredAt) return checkAlreadyReleased(tx, reviewId, current.content);
    if (current.post.workspace.creatorId !== ownerId)
      throw new ConflictError(serverMessage("Workspace admins changed. Reload and try again."));
    await requireWorkspaceDestinations(tx, workspaceId, ownerId, {
      ...current.content,
      plannedAt: immediate ? null : time,
    });
    await assertCanCreatePost(ownerId, tx, {
      action: "create_schedule_post",
      socialAccounts: toBillingSocialAccounts(validation.accounts),
      threadSegments: longestThreadLength(accountIds, undefined, accountOverrides),
    });
    const delivery = await new PostsModel(ownerId).createPost(
      {
        ...params,
        workspaceReviewId: reviewId,
        // A category deleted since approval has been cleared by the foreign key.
        categoryId: current.post.categoryId ?? undefined,
        repeatRule: content.repeatRule,
        scheduledFor,
        status: "scheduled",
        quotePostId: content.quotePostId ?? undefined,
        repostEnabled: content.repost?.enabled,
        repostDelayHours: content.repost?.delayHours,
        utm,
      },
      ownerId,
      tx,
    );
    await tx.teamPost.update({
      where: { id: postId },
      data: { plannedAt: scheduledFor, deliveredAt: new Date(), revision: { increment: 1 } },
    });
    await recordEvent(tx, postId, recordedBy, immediate ? "publish requested" : "scheduled", "", reviewId);
    return delivery.id;
  });
  if (immediate && deliveryId) await publishWorkspacePostNow(deliveryId, reviewId);
}
