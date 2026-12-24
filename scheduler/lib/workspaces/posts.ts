import { isDeepStrictEqual } from "node:util";

import { Prisma, type TeamPost, type TeamReview } from "@prisma/client";

import { normalizePlatformId } from "@/components/visual/platforms";
import { recordFunnelEvent } from "@/lib/analytics/events";
import { pricingEnabled } from "@/lib/billing/plans";
import { lockUserForQuota } from "@/lib/billing/subscriptions";
import { requireBigBang } from "@/lib/features";
import { serverMessage } from "@/lib/i18n/server";
import { requireLinkUtm } from "@/lib/link-utm/access";
import { prisma } from "@/lib/prisma";
import { BadRequestError, ConflictError, NotFoundError } from "@/lib/utils/errors";

import { authorize, lockWorkspace, membership, type Tx } from "./access";
import { requireWorkspaceDestinations } from "./connections";
import { snapshotSchema, variantFileIds, type Actor, type Snapshot, type WorkspaceCommand } from "./contracts";
import { prepareOwnerRemoval } from "./ownership";
import { removeDeliveries } from "./remove-deliveries";
import { changeSettings } from "./settings";

export async function recordEvent(
  tx: Tx,
  postId: string,
  actor: Pick<Actor, "id" | "name"> & { email?: string },
  kind: string,
  body: string,
  reviewId?: string,
) {
  await tx.teamEvent.create({
    data: { postId, actorId: actor.id, actorName: actor.name?.trim() || actor.email || "", kind, body, reviewId },
  });
}
export function stale(): never {
  throw new ConflictError(serverMessage("This post changed. Reload it before continuing."));
}
export async function runCommand(
  actor: Actor,
  workspaceId: string,
  cmd: Exclude<WorkspaceCommand, { action: "release" | "retry" }>,
  options?: { transaction: Tx; newPostId?: string; directPublish?: boolean },
) {
  const execute = async (
    tx: Tx,
  ): Promise<Awaited<ReturnType<typeof changeSettings>> | Awaited<ReturnType<typeof applyReviewAction>> | TeamPost> => {
    const successor =
      cmd.action === "remove" ? await prepareOwnerRemoval(tx, workspaceId, actor.id, cmd.userId) : undefined;
    let lockedOwner: string | undefined;
    if (
      (pricingEnabled() && (cmd.action === "member" || cmd.action === "invite")) ||
      cmd.action === "deleteWorkspace" ||
      cmd.action === "deletePost" ||
      cmd.action === "move" ||
      cmd.action === "edit"
    ) {
      const caller = await membership(tx, workspaceId, actor.id);
      authorize(
        caller,
        cmd.action === "member" || cmd.action === "invite" || cmd.action === "deleteWorkspace"
          ? "admin"
          : cmd.action === "deletePost"
            ? "edit"
            : "editPost",
      );
      const owner = await tx.teamWorkspace.findUniqueOrThrow({
        where: { id: workspaceId },
        select: { creatorId: true },
      });
      lockedOwner = owner.creatorId;
      await lockUserForQuota(tx, lockedOwner);
    }
    await lockWorkspace(tx, workspaceId);
    if (lockedOwner) {
      const owner = await tx.teamWorkspace.findUniqueOrThrow({
        where: { id: workspaceId },
        select: { creatorId: true },
      });
      if (lockedOwner !== owner.creatorId) stale();
    }
    const member = await membership(tx, workspaceId, actor.id);
    if (!("postId" in cmd) && cmd.action !== "createPost") {
      authorize(member, "admin");
      return changeSettings(tx, workspaceId, cmd, actor.email, successor);
    }
    const post =
      "postId" in cmd
        ? await tx.teamPost.findFirst({
            where: { id: cmd.postId, workspaceId },
            include: { state: true, workspace: { select: { creatorId: true } } },
          })
        : null;
    if (cmd.action !== "createPost" && !post) throw new NotFoundError(serverMessage("Post not found"));
    if (cmd.action === "comment" || cmd.action === "decide" || cmd.action === "submit" || cmd.action === "approve") {
      if (cmd.action === "approve" || cmd.action === "decide") authorize(member, "approve");
      else if (cmd.action === "submit" || !member.approver) authorize(member, "edit");
      if (!post) stale();
      return applyReviewAction(tx, post, actor, cmd, options?.directPublish);
    }
    const states = await tx.teamState.findMany({ where: { workspaceId } });
    const state = (kind: string) => states.find((s) => s.kind === kind)!.id;
    authorize(member, cmd.action === "edit" || cmd.action === "move" ? "editPost" : "edit");
    if (post && "revision" in cmd && cmd.revision !== post.revision) stale();
    const current = post ? snapshotSchema.parse({ ...post, plannedAt: post.plannedAt?.toISOString() ?? null }) : null;
    async function invalidate() {
      if (!post?.currentReviewId) return;
      const pending = await tx.teamReview.updateMany({
        where: { id: post.currentReviewId, outcome: null },
        data: { outcome: "superseded" },
      });
      if (pending.count) await recordEvent(tx, post.id, actor, "superseded", "", post.currentReviewId);
      else if (post.state.kind === "approved")
        await recordEvent(tx, post.id, actor, "approval invalidated", "", post.currentReviewId);
    }
    if (cmd.action === "deletePost" && post) {
      if (post.deliveredAt && current?.variants.every((v) => !v.accountId)) stale();
      await removeDeliveries(tx, workspaceId, post.workspace.creatorId, post.id);
      return tx.teamPost.delete({ where: { id: post.id } });
    }
    if (cmd.action === "move" && post) {
      const next = states.find((s) => s.id === cmd.stateId);
      if (!next)
        throw new ConflictError(serverMessage("This workflow state was removed. Reload the post and try again."));
      if (next.kind !== "draft") throw new BadRequestError(serverMessage("Use a review decision to enter this state"));
      if (post.stateId === next.id) return;
      if (post.deliveredAt) {
        if (current?.variants.every((v) => !v.accountId)) stale();
        await removeDeliveries(tx, workspaceId, post.workspace.creatorId, post.id);
      }
      await invalidate();
      await recordEvent(tx, post.id, actor, "moved", next.name);
      return tx.teamPost.update({
        where: { id: post.id },
        data: { stateId: next.id, deliveredAt: null, currentReviewId: null, revision: { increment: 1 } },
      });
    }
    if (cmd.action !== "edit" && cmd.action !== "createPost")
      throw new BadRequestError(serverMessage("Unknown post action"));
    if (cmd.repeatRule || cmd.categoryId || (current?.categoryId && cmd.categoryId === null))
      await requireBigBang(actor.id);
    if (
      cmd.categoryId &&
      !(await tx.postCategory.findFirst({
        where: { id: cmd.categoryId, workspaceId },
        select: { id: true },
      }))
    )
      throw new NotFoundError(serverMessage("Category not found"));
    if (cmd.utm) await requireLinkUtm(actor.id);
    if (cmd.ownerId) await membership(tx, workspaceId, cmd.ownerId);
    const snapshot: Snapshot = snapshotSchema.parse({
      ...cmd,
      // Preserve the internal label for historical versions and metadata-only edits.
      title:
        current && isDeepStrictEqual(current.variants, cmd.variants)
          ? current.title
          : cmd.variants
              .find((v) => v.caption.trim())
              ?.caption.trim()
              .slice(0, 80)
              // The title limit counts UTF-16 units. Drop a high surrogate split by the cut.
              .replace(/[\uD800-\uDBFF]$/u, "") || "Untitled post",
      categoryId: cmd.categoryId === undefined ? current?.categoryId : cmd.categoryId,
      quotePostId: cmd.quotePostId === undefined ? (current?.quotePostId ?? null) : cmd.quotePostId,
      repeatRule: cmd.repeatRule === undefined ? (current?.repeatRule ?? null) : cmd.repeatRule,
      repost: cmd.repost === undefined ? (current?.repost ?? null) : cmd.repost,
      utm: cmd.utm === undefined ? current?.utm : cmd.utm,
    });
    if (!snapshot.utm) delete snapshot.utm;
    const fileIds = [...new Set(snapshot.variants.flatMap((variant) => variantFileIds(variant)))];
    if (fileIds.length !== (await tx.teamFile.count({ where: { workspaceId, id: { in: fileIds } } })))
      throw new BadRequestError(serverMessage("File unavailable"));
    const workspace = await tx.teamWorkspace.findUniqueOrThrow({ where: { id: workspaceId } });
    for (const v of snapshot.variants) {
      if (!v.accountId) {
        v.destination = null;
        continue;
      }
      const prior = current?.variants.find((old) => old.platform === v.platform && old.accountId === v.accountId);
      if (
        prior?.destination &&
        (!v.destination || v.destination.platformAccountId === prior.destination.platformAccountId)
      ) {
        v.destination = prior.destination;
        continue;
      }
      const account = await tx.connectedAccount.findFirst({
        where: { id: v.accountId, workspaceId, userId: workspace.creatorId },
      });
      if (
        !account ||
        normalizePlatformId(account.platform) !== v.platform ||
        (v.destination && v.destination.platformAccountId !== account.platformAccountId)
      )
        throw new BadRequestError(
          serverMessage("Connected destination unavailable. Choose an account connected to this workspace."),
        );
      v.destination = {
        label: account.displayName || account.username || account.platformAccountId,
        platformAccountId: account.platformAccountId,
      };
    }
    const data = {
      ...snapshot,
      repeatRule: snapshot.repeatRule ?? Prisma.DbNull,
      repost: snapshot.repost ?? Prisma.DbNull,
      plannedAt: snapshot.plannedAt ? new Date(snapshot.plannedAt) : null,
      ownerId: cmd.ownerId,
      dueAt: cmd.dueAt ? new Date(cmd.dueAt) : null,
    };
    if (!post) {
      const item = await tx.teamPost.create({
        data: { ...data, id: options?.newPostId, workspaceId, stateId: state("draft") },
      });
      await recordEvent(tx, item.id, actor, "created", "");
      return item;
    }
    const changed = !isDeepStrictEqual(snapshot, current);
    if (changed && post.deliveredAt) {
      if (
        !member.approver ||
        post.state.kind !== "approved" ||
        !post.currentReviewId ||
        current?.variants.every((v) => !v.accountId)
      )
        throw new ConflictError(serverMessage("Released content is locked"));
      // The quota and workspace locks are held. If dispatch has already claimed
      // the delivery, abort the edit instead of scheduling a second version.
      await removeDeliveries(tx, workspaceId, post.workspace.creatorId, post.id);
    }
    if (changed) await invalidate();
    await recordEvent(tx, post.id, actor, "edited", "");
    return tx.teamPost.update({
      where: { id: post.id },
      data: {
        ...data,
        revision: { increment: 1 },
        ...(changed && post.currentReviewId
          ? { currentReviewId: null, deliveredAt: null, stateId: state("draft") }
          : {}),
      },
    });
  };
  if (options) return execute(options.transaction);
  const result = await prisma.$transaction(execute);
  if (pricingEnabled() && ["approve", "decide", "invite", "submit", "member", "createPost"].includes(cmd.action)) {
    const owner = await prisma.teamWorkspace
      .findUnique({ where: { id: workspaceId }, select: { creatorId: true } })
      .catch(() => null);
    if (owner)
      await recordFunnelEvent(owner.creatorId, "usage_recorded", {
        planAtTime: true,
        properties: { resource: "team_" + cmd.action, used: 1 },
      });
  }
  return result;
}

// Caller holds the workspace lock and has authorized this specific action.
export async function applyReviewAction(
  tx: Tx,
  post: Prisma.TeamPostGetPayload<{ include: { state: true; workspace: { select: { creatorId: true } } } }>,
  actor: Pick<Actor, "id" | "name">,
  cmd: Extract<WorkspaceCommand, { action: "comment" | "decide" | "submit" | "approve" }>,
  directPublish = false,
): Promise<TeamPost | TeamReview | { id: string | null } | undefined> {
  const { workspaceId } = post;
  const states = await tx.teamState.findMany({ where: { workspaceId } });
  const state = (kind: string) => states.find((s) => s.kind === kind)!.id;
  if (cmd.action === "comment") {
    await recordEvent(tx, cmd.postId, actor, "comment", cmd.body, post.currentReviewId ?? undefined);
    return;
  }
  if (cmd.action === "decide") {
    if (post.currentReviewId !== cmd.reviewId) stale();
    const review = await tx.teamReview.findFirstOrThrow({ where: { id: cmd.reviewId, postId: cmd.postId } });
    if (review.outcome === cmd.outcome && review.decidedBy === actor.id) return;
    if (review.outcome || post.state.kind !== "review") stale();
    if (cmd.outcome === "approved") {
      const snapshot = snapshotSchema.parse(review.snapshot);
      await requireWorkspaceDestinations(tx, workspaceId, post.workspace.creatorId, snapshot);
    }
    await tx.teamReview.update({
      where: { id: review.id },
      data: { outcome: cmd.outcome, decidedBy: actor.id, decidedAt: new Date() },
    });
    await recordEvent(tx, post.id, actor, cmd.outcome, cmd.body, review.id);
    return tx.teamPost.update({
      where: { id: post.id },
      data: { revision: { increment: 1 }, stateId: state(cmd.outcome === "approved" ? "approved" : "draft") },
    });
  }
  if (cmd.action === "submit" && post.state.kind === "review" && post.revision === cmd.revision + 1)
    return { id: post.currentReviewId };
  if (cmd.revision !== post.revision) stale();
  const current = snapshotSchema.parse({ ...post, plannedAt: post.plannedAt?.toISOString() ?? null });
  const direct = cmd.action === "approve";
  if (direct && post.state.kind === "review") stale();
  if (post.deliveredAt || post.state.kind === "approved")
    throw new ConflictError(serverMessage("This version is already approved"));
  if (post.state.kind === "review") return { id: post.currentReviewId };
  if (current.variants.some((v) => !v.caption.trim() && v.fileIds.length === 0))
    throw new BadRequestError(serverMessage("Add a caption or media to each platform"));
  await requireWorkspaceDestinations(tx, workspaceId, post.workspace.creatorId, current);
  const review = await tx.teamReview.create({
    data: {
      postId: post.id,
      snapshot: current,
      requestedBy: actor.id,
      ...(direct && { outcome: "approved", decidedBy: actor.id, decidedAt: new Date() }),
    },
  });
  await tx.teamPost.update({
    where: { id: post.id },
    data: {
      stateId: state(direct ? "approved" : "review"),
      currentReviewId: review.id,
      revision: { increment: 1 },
    },
  });
  await recordEvent(
    tx,
    post.id,
    actor,
    direct ? (directPublish ? "direct publish" : "approved") : "submitted",
    "",
    review.id,
  );
  return review;
}
