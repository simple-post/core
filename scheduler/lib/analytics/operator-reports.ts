import { DEMO_LOGIN_EMAIL } from "@/lib/auth/test-users";
import { attribution, buildExperimentReport } from "@/lib/experiments/report";
import { prisma } from "@/lib/prisma";

type Range = { start: Date; end: Date };

export function acquisitionAccounts(range: Range) {
  return prisma.user.findMany({
    where: {
      createdAt: { gte: range.start, lt: range.end },
      acquisition: { not: null },
      isAdmin: false,
      analyticsExcluded: false,
      email: { not: DEMO_LOGIN_EMAIL },
    },
    select: {
      id: true,
      name: true,
      email: true,
      createdAt: true,
      acquisition: true,
      freeTrial: { select: { startsAt: true, expiresAt: true } },
      firstPayment: { select: { paidAt: true, planKey: true } },
      subscription: { select: { status: true, planKey: true } },
      openAiAdsMeasurement: {
        select: { permissionRevokedAt: true, reportedKinds: true, skippedKinds: true, lastError: true },
      },
      activationMilestone: {
        select: {
          socialConnectedAt: true,
          aiConnectedAt: true,
          firstPostCreatedAt: true,
          firstPostScheduledAt: true,
          firstPostPublishedAt: true,
        },
      },
    },
    orderBy: { createdAt: "desc" },
    take: 10_001,
  });
}

export async function experimentReport(experiment: string, range: Range) {
  const now = new Date();
  const [exposures, accounts] = await Promise.all([
    prisma.experimentExposure.findMany({
      where: { experimentId: experiment, exposedAt: { gte: range.start, lt: range.end } },
      orderBy: { exposedAt: "asc" },
      take: 10_001,
    }),
    prisma.user.findMany({
      where: {
        experimentAttribution: { not: null },
        createdAt: { gte: range.start, lt: new Date(Math.min(+now + 1, +range.end + 7 * 86_400_000)) },
      },
      select: {
        createdAt: true,
        experimentAttribution: true,
        activationMilestone: { select: { socialConnectedAt: true, firstPostPublishedAt: true } },
        firstPayment: { select: { paidAt: true, amountPaid: true } },
      },
      take: 10_001,
    }),
  ]);
  if (exposures.length > 10_000 || accounts.length > 10_000) return null;
  return buildExperimentReport(
    exposures,
    accounts.filter((a) => attribution(a.experimentAttribution)?.experimentId === experiment),
    now,
  );
}
