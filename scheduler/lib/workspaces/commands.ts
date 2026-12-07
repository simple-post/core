import { prisma } from "@/lib/prisma";

import { deliverWorkspaceInvitation } from "./invitations";
import { normalizeWorkspaceLogo } from "./logo";
import { runCommand } from "./posts";
import { cancelDelivery, release } from "./release";
import { notifyReviewActivity } from "./review-notifications";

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
  const result =
    command.action === "release"
      ? await release(actor, id, command.postId, command.reviewId)
      : command.action === "cancelDelivery"
        ? await cancelDelivery(actor, id, command.postId, command.deliveryId)
        : await runCommand(actor, id, command);
  const resultId = result && "id" in result ? result.id : null;
  if (resultId && (command.action === "invite" || command.action === "resendInvite")) {
    return { id: resultId, invitationEmailSent: await deliverWorkspaceInvitation(resultId) };
  }
  if (command.action === "submit" || command.action === "decide" || command.action === "comment") {
    await notifyReviewActivity(id, command.postId);
  }
  return { id: resultId };
}
