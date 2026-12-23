import { randomBytes } from "node:crypto";

import { z } from "zod";

import { hasFeature } from "@/lib/features";
import { createLogger, serializeError } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { ApiError, ForbiddenError, NotFoundError } from "@/lib/utils/errors";
import { authorize, membership, lockWorkspace, type Tx } from "@/lib/workspaces/access";
import { workspaceIdSchema } from "@/lib/workspaces/contracts";
import { guestActorId } from "@/lib/workspaces/guests";
import { applyReviewAction, stale } from "@/lib/workspaces/posts";
import { releasePlanned } from "@/lib/workspaces/release";

const log = createLogger("post-shares");

const recipient = z.object({
  name: z.string().trim().min(1).max(80),
  permission: z.enum(["view", "comment", "approve"]),
});
const requestSchema = z
  .object({
    postId: workspaceIdSchema,
    workspaceId: workspaceIdSchema.optional(),
    recipient: recipient.optional(),
    revokeId: workspaceIdSchema.optional(),
    listOnly: z.boolean().optional(),
  })
  .strict();

async function requirePilot(id: string, team: boolean) {
  if (!(await hasFeature(id, "BIGBANG")) || (team && !(await hasFeature(id, "TEAM_WORKSPACES"))))
    throw new NotFoundError();
}

export async function manageShares(creatorId: string, input: unknown) {
  const { postId, workspaceId, recipient, revokeId, listOnly } = requestSchema.parse(input);
  await requirePilot(creatorId, !!workspaceId);
  return prisma.$transaction(async (tx) => {
    const fixedKey = (workspaceId ? "team:" : "personal:") + postId;
    let admin = false;
    if (workspaceId) {
      await lockWorkspace(tx, workspaceId);
      const member = await membership(tx, workspaceId, creatorId);
      authorize(member, recipient?.permission === "approve" ? "admin" : "edit");
      admin = member.role === "Admin";
      if (!(await tx.teamPost.count({ where: { id: postId, workspaceId } }))) throw new NotFoundError();
    } else {
      if (recipient) throw new ForbiddenError();
      if (!(await tx.post.count({ where: { id: postId, userId: creatorId, workspaceReviewId: null } })))
        throw new NotFoundError();
    }
    const target = workspaceId ? { teamPostId: postId } : { postId };
    const visible = { ...target, ...(!admin && { OR: [{ fixedKey }, { creatorId, permission: { not: "approve" } }] }) };
    if (!listOnly) {
      const token = randomBytes(32).toString("base64url");
      if (revokeId) {
        await tx.postShare.deleteMany({ where: { ...visible, id: revokeId } });
      } else if (recipient) {
        await tx.postShare.create({ data: { ...target, creatorId, token, ...recipient } });
      } else {
        await tx.postShare.upsert({
          where: { fixedKey },
          create: { ...target, creatorId, fixedKey, permission: "view", token },
          update: { creatorId },
        });
      }
    }
    return tx.postShare.findMany({
      where: visible,
      select: { id: true, token: true, name: true, permission: true },
      orderBy: { id: "asc" },
    });
  });
}

export async function resolveShare(where: { token: string } | { id: string }, tx: Tx = prisma) {
  const share = await tx.postShare.findUnique({ where, include: { teamPost: { select: { workspaceId: true } } } });
  if (!share) throw new NotFoundError();
  await requirePilot(share.creatorId, !!share.teamPost);
  if (share.teamPost) {
    const member = await membership(tx, share.teamPost.workspaceId, share.creatorId);
    authorize(member, share.permission === "approve" ? "admin" : "edit");
  }
  return share;
}

export const publicRequest = z.object({
  token: z.string().regex(/^[\w-]{43}$/),
  action: z
    .discriminatedUnion("kind", [
      z.object({ kind: z.literal("comment"), body: z.string().trim().min(1).max(4000) }),
      z.object({ kind: z.literal("approve"), revision: z.int().positive() }),
    ])
    .optional(),
});

export async function respond(token: string, action: NonNullable<z.infer<typeof publicRequest>["action"]>) {
  const approval = await prisma.$transaction(async (tx) => {
    const link = await tx.postShare.findUnique({
      where: { token },
      select: { teamPost: { select: { workspaceId: true } } },
    });
    if (!link?.teamPost) throw new NotFoundError();
    await lockWorkspace(tx, link.teamPost.workspaceId);
    const share = await resolveShare({ token }, tx);
    if (
      !share.teamPostId ||
      !share.name ||
      !(share.permission === "approve" || (share.permission === "comment" && action.kind === "comment"))
    )
      throw new ForbiddenError();
    const post = await tx.teamPost.findUniqueOrThrow({
      where: { id: share.teamPostId },
      include: { state: true, workspace: { select: { creatorId: true } } },
    });
    const actor = { id: guestActorId(share.id), name: share.name + " (guest)" };
    const postId = post.id;
    if (action.kind === "comment") {
      // Serialize this check with the event insert under the existing workspace lock.
      const recent = await tx.teamEvent.count({
        where: { postId, actorId: actor.id, kind: "comment", createdAt: { gte: new Date(Date.now() - 60_000) } },
      });
      if (recent >= 10) throw new ApiError("Too many comments", 429);
      await applyReviewAction(tx, post, actor, { postId, action: "comment", body: action.body });
      return;
    }
    if (action.revision !== post.revision) stale();
    const pendingId = post.state.kind === "review" ? post.currentReviewId : null;
    const result = await applyReviewAction(
      tx,
      post,
      actor,
      pendingId
        ? { action: "decide", postId, reviewId: pendingId, outcome: "approved", body: "" }
        : { action: "approve", postId, revision: action.revision },
    );
    const reviewId = pendingId ?? result?.id;
    if (!reviewId) return;
    return { guest: actor, postId, reviewId, workspaceId: post.workspaceId, creatorId: share.creatorId };
  });
  if (!approval) return;
  const { guest, postId, reviewId, workspaceId, creatorId } = approval;
  try {
    // resolveShare confirmed that the admin who made this link may still approve,
    // so their membership authorizes the release. The activity names the guest.
    const admin = await prisma.user.findUniqueOrThrow({
      where: { id: creatorId },
      select: { id: true, email: true, emailVerified: true, name: true },
    });
    await releasePlanned(admin, workspaceId, postId, reviewId, guest);
  } catch (error) {
    // The approval is saved and the guest cannot fix this. The post page offers the team a retry.
    log.error({ err: serializeError(error), postId }, "Could not schedule a post approved by a guest");
  }
}
