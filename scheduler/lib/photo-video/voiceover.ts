import { speechSchema, type Speech } from "@simple-post/video-core";

import { type PlanKey, isPlanKey } from "@/lib/billing/plans";
import { type BillingStatus, getBillingStatus, lockUserForQuota } from "@/lib/billing/subscriptions";
import { prisma } from "@/lib/prisma";
import { ApiError, BadRequestError, PaymentRequiredError } from "@/lib/utils/errors";

const monthlyLimits = { basic: 60, advanced: 180, pro: 360 } satisfies Record<PlanKey, number>;

export type VoiceoverAccess = { limit: number };

function planLimit(billing: BillingStatus) {
  const plan = billing.plan?.key;
  return billing.accessType === "stripe" && billing.subscription?.status === "active" && isPlanKey(plan)
    ? monthlyLimits[plan]
    : 0;
}

function voiceoverWorker() {
  const { VIDEO_DEPTH_URL, VIDEO_DEPTH_TOKEN } = process.env;
  if (!VIDEO_DEPTH_URL || !VIDEO_DEPTH_TOKEN) return;
  return { url: new URL("/v1/voiceover", VIDEO_DEPTH_URL), authorization: `Bearer ${VIDEO_DEPTH_TOKEN}` };
}

async function workerAvailable(worker: NonNullable<ReturnType<typeof voiceoverWorker>>) {
  const result = await fetch(worker.url, {
    headers: { authorization: worker.authorization },
    redirect: "error",
    signal: AbortSignal.timeout(3000),
  }).catch(() => undefined);
  await result?.body?.cancel();
  return result?.status === 204;
}

export async function videoVoiceoverAccess(userId: string): Promise<VoiceoverAccess> {
  const limit = planLimit(await getBillingStatus(userId));
  const worker = voiceoverWorker();
  return { limit: limit && worker && (await workerAvailable(worker)) ? limit : 0 };
}

export async function generateVideoVoiceover(userId: string, input: Speech, projectId?: string) {
  const speech = speechSchema.parse(input);
  if (!planLimit(await getBillingStatus(userId)))
    throw new PaymentRequiredError("AI voiceover is available on paid plans.");
  const worker = voiceoverWorker();
  // Check availability outside the database lock. In a rolling deploy the
  // worker may start before its OpenAI credentials are configured.
  if (!worker || !(await workerAvailable(worker))) throw new ApiError("AI voiceover is currently unavailable.", 503);
  const id = await prisma.$transaction(async (tx) => {
    await lockUserForQuota(tx, userId);
    const limit = planLimit(await getBillingStatus(userId, tx));
    if (!limit) throw new PaymentRequiredError("AI voiceover is available on paid plans.");

    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const monthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    const used = await tx.videoVoiceoverGeneration.count({
      where: { userId, createdAt: { gte: monthStart, lt: monthEnd } },
    });
    if (used >= limit) {
      throw new ApiError("You reached your AI voiceover limit for this month. You can still upload audio.", 429);
    }
    await tx.videoVoiceoverGeneration.deleteMany({
      where: { userId, createdAt: { lt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)) } },
    });
    const generation = await tx.videoVoiceoverGeneration.create({
      data: { userId, projectId, createdAt: now },
      select: { id: true },
    });
    return generation.id;
  });

  // Release the database lock before contacting the worker. Each provider attempt
  // consumes a slot because interrupted calls can still incur provider charges.
  const response = await fetch(worker.url, {
    method: "POST",
    headers: { authorization: worker.authorization, "content-type": "application/json" },
    body: JSON.stringify(speech),
    redirect: "error",
    signal: AbortSignal.timeout(130_000),
  }).catch(() => undefined);
  if (!response?.ok || response.headers.get("content-type") !== "audio/wav") {
    await response?.body?.cancel();
    if (response?.status === 422) throw new BadRequestError("Shorten the script to fit a 60-second voiceover.");
    throw new ApiError("Could not generate the voiceover. Try again shortly.", 502);
  }
  return { id, wav: Buffer.from(await response.arrayBuffer()) };
}
