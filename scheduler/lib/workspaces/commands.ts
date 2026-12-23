import { serverMessage } from "@/lib/i18n/server";
import { recyclingPlan } from "@/lib/posting/recycling";
import { prisma } from "@/lib/prisma";
import { BadRequestError } from "@/lib/utils/errors";

import { authorize, membership, type Tx } from "./access";
import { deliverWorkspaceInvitation } from "./invitations";
import { normalizeWorkspaceLogo } from "./logo";
import { runCommand } from "./posts";
import { release } from "./release";
import { retryDelivery } from "./retry-delivery";

import type { Actor, personalWorkspaceFields, WorkspaceCommand } from "./contracts";
import type { z } from "zod";

export async function updatePersonalWorkspace(userId: string, values: z.infer<typeof personalWorkspaceFields>) {
  const personal = await prisma.user.update({
    where: { id: userId },
    data: {
      personalWorkspaceName: values.name,
      personalWorkspaceColor: values.color,
      personalWorkspaceLogo: await normalizeWorkspaceLogo(values.logo),
    },
    select: { personalWorkspaceLogo: true },
  });
  return { personal: { name: values.name, color: values.color, logo: personal.personalWorkspaceLogo } };
}

/** Both browser and MCP commands use the same transactions and invitation delivery. */
export async function applyWorkspaceCommand(actor: Actor, id: string, command: WorkspaceCommand) {
  if ((command.action === "createPost" || command.action === "edit") && command.intent) {
    const { intent } = command;
    if ((intent === "now") !== (command.plannedAt === null))
      throw new BadRequestError(serverMessage("Choose a future publication time before continuing."));
    // Saving and requesting or granting approval share a lock. A rejected
    // Post Now request cannot leave a draft or change an existing post.
    const plan = await recyclingPlan(actor.id, command.plannedAt ? new Date(command.plannedAt) : null, command);
    const save = async (transaction: Tx, command: Extract<WorkspaceCommand, { action: "edit" | "createPost" }>) => {
      const options = { transaction };
      const saved = await runCommand(actor, id, command, options);
      if (!saved || !("revision" in saved)) throw new Error("Missing saved workspace post");
      // A metadata-only edit keeps the snapshot. Approve the existing
      // request instead of creating a second review for the same version.
      if (saved.currentReviewId && intent !== "review") {
        const current = await transaction.teamReview.findUniqueOrThrow({
          where: { id: saved.currentReviewId },
          select: { outcome: true },
        });
        if (current.outcome === "approved" && intent === "schedule") {
          authorize(await membership(transaction, id, actor.id), "approve");
          return { postId: saved.id, reviewId: saved.currentReviewId };
        }
        if (!current.outcome) {
          await runCommand(
            actor,
            id,
            { action: "decide", postId: saved.id, reviewId: saved.currentReviewId, outcome: "approved", body: "" },
            options,
          );
          return { postId: saved.id, reviewId: saved.currentReviewId };
        }
      }
      const review = await runCommand(
        actor,
        id,
        { action: intent === "review" ? "submit" : "approve", postId: saved.id, revision: saved.revision },
        { ...options, directPublish: intent === "now" },
      );
      if (!review || !("id" in review) || !review.id) throw new Error("Missing workspace review");
      return { postId: saved.id, reviewId: review.id };
    };
    const saved = await prisma.$transaction(
      async (tx) => {
        const results = [await save(tx, command)];
        for (const date of plan.dates) {
          results.push(
            await save(tx, {
              action: "createPost",
              intent,
              plannedAt: date.toISOString(),
              ownerId: command.ownerId,
              dueAt: command.dueAt,
              variants: command.variants,
              repost: command.repost,
              categoryId: command.categoryId,
              utm: command.utm,
              quotePostId: command.quotePostId,
            }),
          );
        }
        return results;
      },
      plan.dates.length > 0 ? { timeout: 30_000 } : undefined,
    );
    let deliveryError: string | ReturnType<typeof serverMessage> | undefined;
    if (intent !== "review") {
      for (const { postId, reviewId } of saved)
        try {
          await release(actor, id, postId, reviewId, undefined, intent === "now");
        } catch (error) {
          // The approved post already exists. Return its ID so retrying does
          // not create a duplicate or publish twice.
          deliveryError ??=
            error instanceof BadRequestError ? error.message : serverMessage("Failed to schedule post.");
        }
    }
    return { id: saved[0].postId, ...(deliveryError ? { deliveryError } : {}) };
  }
  if (command.action === "retry") {
    await retryDelivery(actor, id, command.postId, command.reviewId);
    return { id: command.postId };
  }
  const result =
    command.action === "release"
      ? await release(actor, id, command.postId, command.reviewId, command.plannedAt, command.immediate)
      : await runCommand(actor, id, command);
  if (command.action === "approve" || (command.action === "decide" && command.outcome === "approved")) {
    const reviewId = command.action === "decide" ? command.reviewId : result && "id" in result ? result.id : null;
    if (
      reviewId &&
      (await prisma.teamPost.findFirst({
        where: {
          id: command.postId,
          workspaceId: id,
          currentReviewId: reviewId,
          plannedAt: { not: null },
          deliveredAt: null,
        },
        select: { id: true },
      }))
    )
      await release(actor, id, command.postId, reviewId);
  }
  const resultId = result && "id" in result ? result.id : null;
  if (resultId && (command.action === "invite" || command.action === "resendInvite")) {
    return { id: resultId, invitationEmailSent: await deliverWorkspaceInvitation(resultId) };
  }
  return { id: resultId };
}
