import { Prisma } from "@prisma/client";

import { TRIAL_DURATION_DAYS } from "@/lib/billing/plans";
import { countAccountsByPlatform } from "@/lib/config";
import { env } from "@/lib/env";
import { billingLogger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

import type { FreeTrial, PrismaClient } from "@prisma/client";

type PrismaTransactionClient = Omit<
  PrismaClient,
  "$connect" | "$disconnect" | "$on" | "$transaction" | "$use" | "$extends"
>;

type TrialClient = PrismaClient | PrismaTransactionClient;

const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

/** Posts in these states have not consumed anything, so they stay free during the trial. */
const UNCHARGED_POST_STATUSES = ["draft"];

/** Failed targets are free; successful targets of a partially failed post still count. */
export function getChargedTrialAccounts<T extends { id: string; platform: string }>(post: {
  status: string;
  accountResults?: unknown;
  accounts: T[];
}): T[] {
  if (post.status === "draft") return [];
  if (post.status !== "failed") return post.accounts;
  const results = post.accountResults;
  if (!results || typeof results !== "object" || Array.isArray(results)) return [];
  return post.accounts.filter((account) => {
    const result = (results as Record<string, unknown>)[account.id];
    return result != null && typeof result === "object" && "success" in result && result.success === true;
  });
}

export function calculateTrialEnd(start: Date, durationDays: number = TRIAL_DURATION_DAYS): Date {
  return new Date(start.getTime() + durationDays * MILLISECONDS_PER_DAY);
}

export function isTrialActive(trial: FreeTrial | null, now: Date = new Date()): boolean {
  if (!trial) return false;
  return trial.startsAt.getTime() <= now.getTime() && trial.expiresAt.getTime() > now.getTime();
}

/** Whole days left, rounded up, so the last partial day still reads as "1 day left". */
export function getTrialDaysRemaining(trial: FreeTrial, now: Date = new Date()): number {
  const remainingMs = trial.expiresAt.getTime() - now.getTime();
  if (remainingMs <= 0) return 0;
  return Math.ceil(remainingMs / MILLISECONDS_PER_DAY);
}

// A trial has to have expired before the launch offer opened. Setting a new
// expiry beyond the deadline also makes every later sign-in a no-op.
const LAUNCH_OFFER_START = new Date("2026-12-25T23:00:00Z");
const LAUNCH_OFFER_END = new Date("2027-01-01T00:00:00Z");

/** Called by the signed-in dashboard and connector authorization, never by background jobs. */
export async function ensureTrialStarted(userId: string, now: Date = new Date()): Promise<FreeTrial | null> {
  if (env.SELF_HOSTED) {
    return null;
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      freeTrial: true,
      subscription: { select: { id: true } },
      complimentaryAccess: { select: { id: true } },
      acquisition: true,
    },
  });

  if (!user) return null;
  if (user.freeTrial) {
    const trial = user.freeTrial;
    if (
      now < LAUNCH_OFFER_START ||
      now >= LAUNCH_OFFER_END ||
      trial.expiresAt > LAUNCH_OFFER_START ||
      user.subscription ||
      user.complimentaryAccess
    )
      return trial;

    // Compare and set on the old expiry so simultaneous app and OAuth visits
    // can't move the window twice. The new start resets the per-platform post count.
    await prisma.freeTrial.updateMany({
      where: {
        id: trial.id,
        userId,
        expiresAt: trial.expiresAt,
        user: {
          emailVerified: true,
          subscription: null,
          complimentaryAccess: null,
          firstPayment: null,
          deletionRequest: null,
        },
      },
      data: { startsAt: now, expiresAt: calculateTrialEnd(now, 30) },
    });
    return prisma.freeTrial.findUnique({ where: { userId } });
  }
  // Any prior subscription or complimentary grant disqualifies a new trial.
  if (user.subscription || user.complimentaryAccess) return null;

  try {
    let previewOffer = false;
    try {
      const acquisition: unknown = user.acquisition ? JSON.parse(user.acquisition) : null;
      previewOffer =
        !!acquisition &&
        typeof acquisition === "object" &&
        "trialOffer" in acquisition &&
        acquisition.trialOffer === "preview_30d_v1";
    } catch {
      // Invalid attribution must never prevent a standard trial.
    }
    const trial = await prisma.freeTrial.create({
      data: { userId, startsAt: now, expiresAt: calculateTrialEnd(now, previewOffer ? 30 : TRIAL_DURATION_DAYS) },
    });
    billingLogger.info({ userId, expiresAt: trial.expiresAt.toISOString() }, "Free trial started");
    return trial;
  } catch (error) {
    // Concurrent requests from the same session can race on the unique userId;
    // the loser just reads the winner's row.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return prisma.freeTrial.findUnique({ where: { userId } });
    }
    throw error;
  }
}

/**
 * Publishes charged against each platform's trial allowance.
 *
 * The unit is one publish to one account, so a post targeting two X accounts
 * costs two X slots, matching what actually goes out to the platform.
 * Scheduled/pending posts reserve slots. Failed targets release their slots;
 * successful targets of partially failed posts retain theirs. Drafts are free.
 */
export async function getTrialPlatformUsage(
  userId: string,
  trial: FreeTrial,
  client: TrialClient = prisma,
): Promise<Record<string, number>> {
  const posts = await client.post.findMany({
    where: {
      importedNativeAccountId: null,
      userId,
      createdAt: { gte: trial.startsAt },
      status: { notIn: UNCHARGED_POST_STATUSES },
    },
    select: { status: true, accountResults: true, accounts: { select: { id: true, platform: true } } },
  });

  return countAccountsByPlatform(posts.flatMap((post) => getChargedTrialAccounts(post)));
}
