import { createHash, createHmac, randomUUID } from "node:crypto";

import { MediaFileSchema } from "@simple-post/sdk";
import { z } from "zod";

import { recordFunnelEvent } from "@/lib/analytics/events";
import { pricingEnabled } from "@/lib/billing/plans";
import { assertActiveSubscription, assertPlanFeature } from "@/lib/billing/subscriptions";
import { appSettings } from "@/lib/config/runtime";
import { hasFeature } from "@/lib/features";
import { outboundKey } from "@/lib/partner/connection";
import { copyMedia } from "@/lib/partner/library";
import { LinkError, peerOrigin } from "@/lib/partner/protocol";
import { prisma } from "@/lib/prisma";
import { authorize, membership } from "@/lib/workspaces/access";

import { photoCommand, photoResult } from "./connected";
import { mediaPilot } from "./pilot";
import { recordSource } from "./usage";

const actions = [
  "discover",
  "describe",
  "list",
  "createAlbum",
  "addSection",
  "deleteSection",
  "renameSection",
  "rename",
  "deleteAlbum",
  "reorder",
  "file",
  "remove",
  "prepare",
  "complete",
  "conversation",
  "sort",
  "apply",
  "undo",
  "preview",
  "analyze",
  "consent",
  "deleteFiles",
  "import",
] as const;
export const command = z.object({ action: z.enum(actions) }).passthrough();
export function configured() {
  return (appSettings.POST_MEDIA_SECRET?.length ?? 0) >= 32;
}
const opaque = (subject: string) =>
  "post_" +
  createHash("sha256")
    .update("media/v1/" + subject)
    .digest("hex")
    .slice(0, 40);
export async function mediaPool(payerId: string, extra?: string) {
  const workspaces = await prisma.teamWorkspace.findMany({ where: { creatorId: payerId }, select: { id: true } });
  const payer = opaque(payerId);
  return {
    payer,
    libraries: [
      payer,
      ...workspaces.map((w) => opaque("workspace:" + w.id)),
      ...(extra ? [opaque("workspace:" + extra)] : []),
    ],
  };
}
async function payer(subject: string) {
  if (!subject.startsWith("workspace:")) return subject;
  const workspace = await prisma.teamWorkspace.findUniqueOrThrow({
    where: { id: subject.slice(10) },
    select: { creatorId: true },
  });
  return workspace.creatorId;
}
export async function mediaTotals(userId: string, tier: string, extra?: string) {
  if (!configured()) return null;
  return z
    .object({
      storageBytes: z.number().nonnegative(),
      pendingBytes: z.number().nonnegative(),
      analyses: z.number().nonnegative(),
    })
    .parse(await rpc(userId, tier, { action: "usage" }, undefined, extra));
}
async function rpc(subject: string, tier: string, input: Record<string, unknown>, partnerKey?: string, extra?: string) {
  const secret = appSettings.POST_MEDIA_SECRET;
  if (!secret || !configured()) throw new LinkError("Media is unavailable.", 503);
  const ownerId = pricingEnabled() && input.action !== "cleanup" ? await payer(subject) : null;
  const pool = ownerId ? await mediaPool(ownerId, extra) : undefined;
  const metered =
    ownerId && ["prepare", "complete", "analyze", "deleteFiles", "importItem", "apply"].includes(String(input.action));
  const body = JSON.stringify({ subject, pool, tier, time: Date.now(), nonce: randomUUID(), input });
  const signature = createHmac("sha256", secret)
    .update("simplephoto/media/v1/" + body)
    .digest("hex");
  const response = await fetch(peerOrigin() + "/api/post-media", {
    method: "POST",
    body,
    headers: {
      "Content-Type": "application/json",
      "x-media-signature": signature,
      ...(partnerKey ? { Authorization: "Bearer " + partnerKey } : {}),
    },
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(
      input.action === "usage"
        ? 3000
        : input.action === "selectDays" || (input.command as { action?: string } | undefined)?.action === "selectDays"
          ? 250_000
          : 60_000,
    ),
  });
  if (ownerId && metered)
    await recordFunnelEvent(ownerId, "usage_recorded", {
      planAtTime: true,
      properties: {
        resource: "media_" + String(input.action),
        outcome: response.ok ? "ok" : "failed",
        status: response.status,
        used: 1,
      },
    });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new LinkError(data?.error || "Media is unavailable.", response.status);
  }
  return response.json();
}
async function dispatch(subject: string, tier: string, input: Record<string, unknown>, workspaceId?: string | null) {
  const live = photoCommand(input, workspaceId);
  if (!live) return rpc(subject, tier, input);
  await assertPlanFeature(subject, "apiAccess", { action: "partner_library" });
  return photoResult(await rpc(subject, tier, live, await outboundKey(subject)));
}
export async function connectedAlbums(userId: string, workspaceId: string | null) {
  if (workspaceId) throw new LinkError("Connections are personal.", 403);
  return dispatch(userId, await mediaAccess(userId), { action: "directory" });
}
export const removeLibrary = (subject: string) => rpc(subject, "trial", { action: "cleanup" });

export async function mediaAccess(userId: string) {
  if (!configured() || !(await hasFeature(userId, "MEDIA"))) throw new LinkError("Media is unavailable.", 404);
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { email: true, emailVerified: true },
  });
  if (!mediaPilot(user)) throw new LinkError("Media is unavailable.", 404);
  const billing = await assertActiveSubscription(userId);
  if (!billing.plan) throw new LinkError("A SimplePost plan is required.", 403);
  return billing.plan.key;
}
export async function mediaScope(userId: string, raw: unknown) {
  const workspaceId = z.string().min(1).max(100).nullish().parse(raw) ?? null;
  if (!workspaceId || !pricingEnabled()) await mediaAccess(userId);
  if (workspaceId) {
    if (!(await hasFeature(userId, "TEAM_WORKSPACES"))) throw new LinkError("Workspace unavailable.", 403);
    authorize(await membership(prisma, workspaceId, userId), "edit");
    if (pricingEnabled()) await mediaAccess(await payer("workspace:" + workspaceId));
  }
  return workspaceId;
}
async function owner(userId: string, workspaceId?: string | null) {
  if (!workspaceId) return userId;
  await mediaScope(userId, workspaceId);
  const subject = "workspace:" + workspaceId;
  await prisma.workspaceLibrary.upsert({
    where: { subject },
    create: { subject, workspaceId },
    update: { touchedAt: new Date() },
  });
  return subject;
}
export async function cleanWorkspaceLibraries() {
  if (!configured()) return;
  const orphan = await prisma.workspaceLibrary.findFirst({
    where: { workspaceId: null, touchedAt: { lt: new Date(Date.now() - 600_000) } },
  });
  if (!orphan) return;
  await removeLibrary(orphan.subject);
  await prisma.workspaceLibrary.deleteMany({ where: { subject: orphan.subject, workspaceId: null } });
}
// Internal series RPCs never accept user-supplied subjects, tiers or signed media URLs.
export async function seriesRpc(
  userId: string,
  input: {
    action:
      | "export"
      | "selectDays"
      | "albumOrder"
      | "draftCaptions"
      | "createSeriesAlbum"
      | "replaceSeriesPhotos"
      | "regroupSeries"
      | "createImportAlbum";
  } & Record<string, unknown>,
  workspaceId?: string | null,
) {
  const subject = await owner(userId, workspaceId);
  return dispatch(subject, await mediaAccess(pricingEnabled() ? await payer(subject) : userId), input, workspaceId);
}

export async function library(userId: string, raw: unknown, workspaceId?: string | null) {
  const input = command.parse(raw);
  const subject = await owner(userId, workspaceId);
  const tier = await mediaAccess(pricingEnabled() ? await payer(subject) : userId);
  // Keep cleanup discoverable even when the response to a provisioning request is lost.
  const mediaOwnerId =
    "post_" +
    createHash("sha256")
      .update("media/v1/" + userId)
      .digest("hex")
      .slice(0, 40);
  if (!workspaceId) await prisma.user.updateMany({ where: { id: userId, mediaOwnerId: null }, data: { mediaOwnerId } });
  if (input.action !== "import") return dispatch(subject, tier, input, workspaceId);
  const ids = z.array(z.string().min(1).max(128)).min(1).max(35).parse(input.assetIds);
  const media = [];
  for (const assetId of ids) {
    const file = MediaFileSchema.parse(await dispatch(subject, tier, { action: "export", assetId }, workspaceId));
    const [copy] = await copyMedia(userId, [file]);
    if (!workspaceId) await recordSource(userId, copy.url, assetId);
    media.push({ ...copy, id: randomUUID() });
  }
  return { media };
}
