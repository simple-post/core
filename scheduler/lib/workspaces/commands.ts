import { serverMessage } from "@/lib/i18n/server";
import { prisma } from "@/lib/prisma";
import { BadRequestError } from "@/lib/utils/errors";

import { authorize, membership } from "./access";
import { deliverWorkspaceInvitation } from "./invitations";
import { normalizeWorkspaceLogo } from "./logo";
import { runCommand } from "./posts";
import { release } from "./release";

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
    const { postId, reviewId } = await prisma.$transaction(async (transaction) => {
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
        options,
      );
      if (!review || !("id" in review) || !review.id) throw new Error("Missing workspace review");
      return { postId: saved.id, reviewId: review.id };
    });
    if (intent !== "review") {
      try {
        await release(actor, id, postId, reviewId, undefined, intent === "now");
      } catch (error) {
        // The approved post already exists. Return its ID so retrying does
        // not create a duplicate or publish twice.
        return {
          id: postId,
          deliveryError: error instanceof BadRequestError ? error.message : serverMessage("Failed to schedule post."),
        };
      }
    }
    return { id: postId };
  }
  const result =
    command.action === "release"
      ? await release(actor, id, command.postId, command.reviewId, command.plannedAt)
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
