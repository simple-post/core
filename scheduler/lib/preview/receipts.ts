import { createHash } from "node:crypto";

import { z } from "zod";

import { SOCIAL_PLATFORM_IDS } from "@/lib/config";
import { env } from "@/lib/env";
import { prisma } from "@/lib/prisma";

import { PREVIEW_ARMS, PREVIEW_PLACEMENTS, PREVIEW_ORIGINS, PREVIEW_SOURCES } from "./handoff";
import { previewId } from "./recovery";

export const receipt = z
  .object({
    id: z.string().refine((value) => !!previewId(value)),
    step: z.enum(["saved", "failed", "retrieved", "save_failed", "applied", "connecting", "returned", "cancelled"]),
    arm: z.enum(PREVIEW_ARMS).default("off"),
    placement: z.enum([...PREVIEW_PLACEMENTS, "unknown"]).default("unknown"),
    source: z.enum(PREVIEW_SOURCES),
    origin: z.enum(PREVIEW_ORIGINS),
    platform: z.string().refine((value) => SOCIAL_PLATFORM_IDS.includes(value)),
  })
  .strict();

function digest(id: string) {
  return createHash("sha256").update(id).digest("hex");
}

// One record across retries, versions and OAuth returns. Events may arrive out of order.
export async function receivePreview(event: z.infer<typeof receipt>, userId: string | null) {
  if (env.SELF_HOSTED) return;
  const { step, platform, source, origin } = event;
  const key = digest(event.id);
  await prisma.$executeRaw`
    INSERT INTO preview_transfer AS t (digest, "userId", platform, source, origin, arm, placement,
      "savedAt","failedAt","retrievedAt","appliedAt","connectingAt","returnedAt","cancelledAt")
    SELECT ${key},${userId}::text,${platform},${source},${origin},${event.arm},${event.placement},
      CASE WHEN ${step}='saved' THEN now() END,
      CASE WHEN ${step} IN ('failed','save_failed') THEN now() END,
      CASE WHEN ${step}='retrieved' THEN now() END,
      CASE WHEN ${step}='applied' THEN now() END,
      CASE WHEN ${step}='connecting' THEN now() END,
      CASE WHEN ${step}='returned' THEN now() END,
      CASE WHEN ${step}='cancelled' THEN now() END
    WHERE ${userId}::text IS NULL OR EXISTS (SELECT 1 FROM "user" WHERE id=${userId} AND NOT ("isAdmin" OR "analyticsExcluded"))
    ON CONFLICT (digest) DO UPDATE SET
      "userId"=coalesce(t."userId",excluded."userId"),
      platform=CASE WHEN t."appliedAt" IS NULL AND excluded."appliedAt" IS NOT NULL THEN excluded.platform ELSE t.platform END,
      "savedAt"=coalesce(t."savedAt",excluded."savedAt"),
      "failedAt"=coalesce(t."failedAt",excluded."failedAt"),
      "retrievedAt"=coalesce(t."retrievedAt",excluded."retrievedAt"),
      "appliedAt"=coalesce(t."appliedAt",excluded."appliedAt"),
      "connectingAt"=coalesce(t."connectingAt",excluded."connectingAt"),
      "returnedAt"=coalesce(t."returnedAt",excluded."returnedAt"),
      "cancelledAt"=coalesce(t."cancelledAt",excluded."cancelledAt")
    WHERE (t."userId" IS NULL OR t."userId"=excluded."userId" OR excluded."userId" IS NULL)
      AND t."receivedAt" > now() - interval '24 hours'`;
  if (!userId) {
    await prisma.$executeRaw`DELETE FROM preview_transfer WHERE digest IN
      (SELECT digest FROM preview_transfer WHERE "userId" IS NULL AND "receivedAt" < now() - interval '24 hours' LIMIT 100)
      AND "userId" IS NULL`;
  }
}

// Link only an applied transfer owned by this browser session's account.
// Publication is derived from the post's actual status and publishedAt, including later edits.
export async function linkPreviewPost(input: string | null, userId: string, postId: string) {
  const id = previewId(input);
  if (!id || env.SELF_HOSTED) return;
  await prisma.$executeRaw`INSERT INTO preview_post ("postId",digest)
    SELECT p.id,t.digest FROM preview_transfer t JOIN post p ON p."userId"=t."userId"
    WHERE t.digest=${digest(id)} AND t."userId"=${userId} AND p.id=${postId}
    AND t."appliedAt" IS NOT NULL AND t."appliedAt" > now() - interval '24 hours'
    ON CONFLICT DO NOTHING`;
}
