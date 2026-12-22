import { speechSchema, type Speech } from "@simple-post/video-core";

import { recordFunnelEvent } from "@/lib/analytics/events";
import { allowances, isPlanKey } from "@/lib/billing/plans";
import { type BillingStatus, getBillingStatus, lockUserForQuota } from "@/lib/billing/subscriptions";
import { appSettings } from "@/lib/config/runtime";
import { prisma } from "@/lib/prisma";
import { ApiError, BadRequestError, PaymentRequiredError } from "@/lib/utils/errors";

export type VoiceoverAccess = { monthlyMinutes: number };

const maxTakeSeconds = 60;
const pcmBytesPerSecond = 24_000 * 2;
const wavHeaderBytes = 44;

function planMinutes(billing: BillingStatus) {
  const plan = billing.plan?.key;
  return billing.accessType === "stripe" && billing.subscription?.status === "active" && isPlanKey(plan)
    ? allowances[plan].minutes
    : 0;
}

function voiceoverWorker() {
  const { VIDEO_DEPTH_URL, VIDEO_DEPTH_TOKEN } = appSettings;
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
  const minutes = planMinutes(await getBillingStatus(userId));
  const worker = voiceoverWorker();
  return { monthlyMinutes: minutes && worker && (await workerAvailable(worker)) ? minutes : 0 };
}

export async function generateVideoVoiceover(userId: string, input: Speech, projectId?: string) {
  const speech = speechSchema.parse(input);
  if (!planMinutes(await getBillingStatus(userId)))
    throw new PaymentRequiredError("AI voiceover is available on paid plans.");
  const worker = voiceoverWorker();
  // Check availability outside the database lock. In a rolling deploy the
  // worker may start before its OpenAI credentials are configured.
  if (!worker || !(await workerAvailable(worker))) throw new ApiError("AI voiceover is currently unavailable.", 503);
  const reservation = await prisma.$transaction(async (tx) => {
    await lockUserForQuota(tx, userId);
    const minutes = planMinutes(await getBillingStatus(userId, tx));
    if (!minutes) throw new PaymentRequiredError("AI voiceover is available on paid plans.");

    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const monthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    const usage = await tx.videoVoiceoverGeneration.aggregate({
      where: { userId, createdAt: { gte: monthStart, lt: monthEnd } },
      _sum: { seconds: true },
    });
    const seconds = Math.min(maxTakeSeconds, minutes * 60 - (usage._sum.seconds ?? 0));
    if (seconds <= 0) {
      throw new ApiError("You reached your AI voiceover limit for this month. You can still upload audio.", 429);
    }
    await tx.videoVoiceoverGeneration.deleteMany({
      where: { userId, createdAt: { lt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)) } },
    });
    const generation = await tx.videoVoiceoverGeneration.create({
      data: { userId, projectId, createdAt: now, seconds },
      select: { id: true },
    });
    return { id: generation.id, seconds };
  });

  // Reserve the maximum duration for this attempt before releasing the quota
  // lock. Keep that reservation on failures that could have incurred charges.
  const response = await fetch(worker.url, {
    method: "POST",
    headers: {
      authorization: worker.authorization,
      "content-type": "application/json",
      "x-voiceover-max-seconds": String(reservation.seconds),
    },
    body: JSON.stringify(speech),
    redirect: "error",
    signal: AbortSignal.timeout(130_000),
  }).catch(() => undefined);
  if (!response?.ok || response.headers.get("content-type") !== "audio/wav") {
    await response?.body?.cancel();
    if (response?.status === 422) {
      throw new BadRequestError(`Shorten the script to fit a ${reservation.seconds}-second voiceover.`);
    }
    throw new ApiError("Could not generate the voiceover. Try again shortly.", 502);
  }
  const wav = Buffer.from(await response.arrayBuffer());
  const audioBytes = wav.length - wavHeaderBytes;
  const seconds = Math.ceil(audioBytes / pcmBytesPerSecond);
  if (audioBytes <= 0 || audioBytes % 2 !== 0 || seconds > reservation.seconds) {
    throw new ApiError("Could not generate the voiceover. Try again shortly.", 502);
  }
  await prisma.videoVoiceoverGeneration.update({ where: { id: reservation.id }, data: { seconds } });
  await recordFunnelEvent(userId, "usage_recorded", {
    key: reservation.id,
    planAtTime: true,
    properties: { resource: "voiceover_seconds", used: seconds },
  });
  return { id: reservation.id, wav };
}
