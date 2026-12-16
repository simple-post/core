import { hostedConfig } from "../../hosted-config/runtime";
import { createHash, createHmac, randomUUID } from "node:crypto";

import { MediaFileSchema } from "@simple-post/sdk";
import { z } from "zod";

import { assertActiveSubscription } from "@/lib/billing/subscriptions";
import { hasFeature } from "@/lib/features";
import { pilotAccount } from "@/lib/partner/connection";
import { copyMedia } from "@/lib/partner/library";
import { LinkError, peerOrigin } from "@/lib/partner/protocol";
import { prisma } from "@/lib/prisma";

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
  return (hostedConfig.POST_MEDIA_SECRET?.length ?? 0) >= 32;
}
async function rpc(subject: string, tier: string, input: Record<string, unknown>) {
  const secret = hostedConfig.POST_MEDIA_SECRET;
  if (!secret || !configured()) throw new LinkError("Media is unavailable.", 503);
  const body = JSON.stringify({ subject, tier, time: Date.now(), nonce: randomUUID(), input });
  const signature = createHmac("sha256", secret)
    .update("simplephoto/media/v1/" + body)
    .digest("hex");
  const response = await fetch(peerOrigin() + "/api/post-media", {
    method: "POST",
    body,
    headers: { "Content-Type": "application/json", "x-media-signature": signature },
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new LinkError(data?.error || "Media is unavailable.", response.status);
  }
  return response.json();
}
export const removeLibrary = (subject: string) => rpc(subject, "trial", { action: "cleanup" });

export async function mediaAccess(userId: string) {
  if (!configured() || !(await hasFeature(userId, "MEDIA"))) throw new LinkError("Media is unavailable.", 404);
  await pilotAccount(userId);
  const billing = await assertActiveSubscription(userId);
  if (!billing.plan) throw new LinkError("A SimplePost plan is required.", 403);
  return billing.plan.key;
}
// Internal series RPCs never accept user-supplied subjects, tiers or signed media URLs.
export async function seriesRpc(
  userId: string,
  input: { action: "albumOrder" | "draftCaptions" } & Record<string, unknown>,
) {
  return rpc(userId, await mediaAccess(userId), input);
}

export async function library(userId: string, raw: unknown) {
  const input = command.parse(raw);
  const tier = await mediaAccess(userId);
  // Keep cleanup discoverable even when the response to a provisioning request is lost.
  const mediaOwnerId =
    "post_" +
    createHash("sha256")
      .update("media/v1/" + userId)
      .digest("hex")
      .slice(0, 40);
  await prisma.user.updateMany({ where: { id: userId, mediaOwnerId: null }, data: { mediaOwnerId } });
  if (input.action !== "import") return rpc(userId, tier, input);
  const ids = z.array(z.string().min(1).max(128)).min(1).max(35).parse(input.assetIds);
  const media = [];
  for (const assetId of ids) {
    const file = MediaFileSchema.parse(await rpc(userId, tier, { action: "export", assetId }));
    const [copy] = await copyMedia(userId, [file]);
    await recordSource(userId, copy.url, assetId);
    media.push({ ...copy, id: randomUUID() });
  }
  return { media };
}
