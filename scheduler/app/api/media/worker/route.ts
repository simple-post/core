import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import { pricingEnabled } from "@/lib/billing/plans";
import { appSettings } from "@/lib/config/runtime";
import { mediaPool, mediaScope, mediaAccess } from "@/lib/media-library/service";
import { prisma } from "@/lib/prisma";

// A Photo worker can check one opaque owner before spending AI allowance.
// This proof is deliberately distinct from commands sent in the other direction.
export async function GET(req: Request) {
  const secret = appSettings.POST_MEDIA_SECRET;
  const owner = req.headers.get("x-media-owner") ?? "";
  const time = req.headers.get("x-media-time") ?? "";
  const signature = req.headers.get("x-media-signature") ?? "";
  const deny = () => new Response(null, { status: 403, headers: { "Cache-Control": "no-store" } });
  if (
    !secret ||
    secret.length < 32 ||
    !/^post_[0-9a-f]{40}$/.test(owner) ||
    !/^\d{13}$/.test(time) ||
    Math.abs(Date.now() - Number(time)) > 60_000 ||
    !/^[0-9a-f]{64}$/.test(signature)
  )
    return deny();
  const proof = createHmac("sha256", secret)
    .update("simplepost/worker/v1/" + owner + "/" + time)
    .digest();
  if (!timingSafeEqual(proof, Buffer.from(signature, "hex"))) return deny();
  const user = await prisma.user.findUnique({
    where: { mediaOwnerId: owner, deletionRequest: null },
    select: { id: true },
  });
  if (!user) {
    // A team owner is derived from the workspace subject, not a member's personal library.
    // Only the existing pilot can authorize a job, and only while they can edit this workspace.
    const libraries = await prisma.workspaceLibrary.findMany({
      where: { workspaceId: { not: null } },
      select: { subject: true, workspaceId: true },
    });
    const library = libraries.find(
      ({ subject }) =>
        "post_" +
          createHash("sha256")
            .update("media/v1/" + subject)
            .digest("hex")
            .slice(0, 40) ===
        owner,
    );
    if (!library?.workspaceId || library.subject !== "workspace:" + library.workspaceId) return deny();
    if (pricingEnabled()) {
      const workspace = await prisma.teamWorkspace.findFirst({
        where: { id: library.workspaceId, creator: { deletionRequest: null } },
        select: { creatorId: true },
      });
      if (!workspace) return deny();
      try {
        const tier = await mediaAccess(workspace.creatorId);
        return Response.json(
          { tier, pool: await mediaPool(workspace.creatorId) },
          { headers: { "Cache-Control": "no-store" } },
        );
      } catch {
        return deny();
      }
    }
    const editors = await prisma.teamMember.findMany({
      where: {
        workspaceId: library.workspaceId,
        role: { in: ["Admin", "Editor"] },
        user: { deletionRequest: null, features: { some: { feature: "MEDIA" } } },
      },
      select: { userId: true },
    });
    for (const editor of editors) {
      try {
        await mediaScope(editor.userId, library.workspaceId);
        const tier = await mediaAccess(editor.userId);
        return Response.json({ tier }, { headers: { "Cache-Control": "no-store" } });
      } catch {
        continue;
      }
    }
    return deny();
  }
  try {
    const tier = await mediaAccess(user.id);
    return Response.json(
      { tier, pool: pricingEnabled() ? await mediaPool(user.id) : undefined },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return deny();
  }
}
