import { generateFileKey, S3MediaUploader, uploadFromBuffer } from "@simple-post/sdk";

import { assertCanCreatePost, lockUserForQuota, toBillingSocialAccounts } from "@/lib/billing/subscriptions";
import { PostsModel } from "@/lib/db";
import { serverMessage } from "@/lib/i18n/server";
import { joinedValidationMessages } from "@/lib/i18n/validation-display";
import { getCredentialIssuesForPublishTime } from "@/lib/oauth/credential-health";
import { longestThreadLength } from "@/lib/posting/thread-length";
import { prisma } from "@/lib/prisma";
import { validateQuoteSource } from "@/lib/quote/source";
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from "@/lib/utils/errors";
import { queueStorageDeletion } from "@/lib/utils/storage-lifecycle";
import { validatePostForAccounts } from "@/lib/validation/sdk-validation";
import type { AccountOptionsMap, AccountOverridesMap, MediaFile } from "@/types";

import { authorize, lockWorkspace, membership, type Tx } from "./access";
import { requireWorkspaceDestinations } from "./connections";
import { snapshotSchema, type Actor } from "./contracts";
import { fileRange, fileStream, releaseFile } from "./files";
import { recordEvent } from "./posts";

async function approved(tx: Tx, actor: Actor, workspaceId: string, postId: string, reviewId: string) {
  authorize(await membership(tx, workspaceId, actor.id), "edit");
  const post = await tx.teamPost.findFirst({
    where: { id: postId, workspaceId },
    include: { state: true, workspace: { select: { creatorId: true } } },
  });
  if (!post) throw new NotFoundError(serverMessage("Post not found"));
  const review = await tx.teamReview.findFirst({ where: { id: reviewId, postId, outcome: "approved" } });
  if (!review || post.currentReviewId !== review.id || post.state.kind !== "approved")
    throw new ConflictError(serverMessage("Approve the current version before releasing it"));
  const content = snapshotSchema.parse(review.snapshot);
  if (post.workspace.creatorId !== actor.id)
    throw new ForbiddenError(serverMessage("Only the workspace owner can schedule posts."));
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

export async function release(actor: Actor, workspaceId: string, postId: string, reviewId: string) {
  const { post, content } = await prisma.$transaction((tx) => approved(tx, actor, workspaceId, postId, reviewId));
  if (post.deliveredAt) return checkAlreadyReleased(prisma, reviewId, content);
  // Avoid media uploads and provider checks when the owner cannot schedule.
  await assertCanCreatePost(actor.id);
  const destinations = await requireWorkspaceDestinations(prisma, workspaceId, actor.id, content);
  const scheduledFor = new Date(content.plannedAt);
  await validateQuoteSource({
    userId: actor.id,
    workspaceId,
    quotePostId: content.quotePostId ?? undefined,
    postingMode: "schedule",
    scheduledFor,
  });
  const uploaded = new Map<string, MediaFile>();
  let uploader: S3MediaUploader | undefined;
  async function upload(fileId: string): Promise<MediaFile> {
    const prior = uploaded.get(fileId);
    if (prior) return prior;
    const file = await releaseFile(workspaceId, fileId);
    const key = generateFileKey(actor.id, file.filename);
    const url = file.legacy
      ? await uploadFromBuffer(await fileRange(file, 0, file.size), key, file.mime)
      : await (uploader ??= new S3MediaUploader()).uploadStream(fileStream(file), key, file.mime, {
          timeoutMs: 10 * 60_000,
        });
    await prisma.$transaction((tx) => queueStorageDeletion(tx, actor.id, url));
    const media: MediaFile = {
      id: file.id,
      url,
      type: file.mime.startsWith("video/") ? "video" : "image",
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
  const params = {
    userId: actor.id,
    workspaceId,
    message: content.variants[0].caption,
    accountIds,
    media: [],
    accountOptions,
    accountOverrides,
  };
  const validation = await validatePostForAccounts(params);
  if (!validation.summary.isValid) throw new BadRequestError(validation.summary.errors.map((e) => e.message).join(" "));
  const issues = await getCredentialIssuesForPublishTime({ userId: actor.id, accountIds, publishAt: scheduledFor });
  if (issues.length > 0) throw new BadRequestError(joinedValidationMessages(issues, " "));
  return prisma.$transaction(async (tx) => {
    // Billing always locks the creator first. Uploads and platform checks run outside both locks.
    await lockUserForQuota(tx, actor.id);
    await lockWorkspace(tx, workspaceId);
    const current = await approved(tx, actor, workspaceId, postId, reviewId);
    if (current.post.deliveredAt) return checkAlreadyReleased(tx, reviewId, current.content);
    await requireWorkspaceDestinations(tx, workspaceId, actor.id, current.content);
    await assertCanCreatePost(actor.id, tx, {
      action: "create_schedule_post",
      socialAccounts: toBillingSocialAccounts(validation.accounts),
      threadSegments: longestThreadLength(accountIds, undefined, accountOverrides),
    });
    await new PostsModel(actor.id).createPost(
      {
        ...params,
        workspaceReviewId: reviewId,
        scheduledFor,
        status: "scheduled",
        quotePostId: content.quotePostId ?? undefined,
        repostEnabled: content.repost?.enabled,
        repostDelayHours: content.repost?.delayHours,
      },
      actor.id,
      tx,
    );
    await tx.teamPost.update({ where: { id: postId }, data: { deliveredAt: new Date(), revision: { increment: 1 } } });
    await recordEvent(tx, postId, actor, "scheduled", "", reviewId);
  });
}

export async function cancelDelivery(actor: Actor, workspaceId: string, postId: string, deliveryId: string) {
  await prisma.$transaction(async (tx) => {
    await lockUserForQuota(tx, actor.id);
    await lockWorkspace(tx, workspaceId);
    authorize(await membership(tx, workspaceId, actor.id), "edit");
    const delivery = await tx.post.findFirst({
      where: { id: deliveryId, userId: actor.id, workspaceReview: { post: { id: postId, workspaceId } } },
      select: { updatedAt: true, status: true },
    });
    if (!delivery) throw new NotFoundError(serverMessage("Delivery unavailable"));
    if (delivery.status !== "scheduled")
      throw new ConflictError(serverMessage("This delivery is no longer scheduled."));
    await new PostsModel(actor.id).deletePost(deliveryId, delivery.updatedAt, tx);
  });
}
