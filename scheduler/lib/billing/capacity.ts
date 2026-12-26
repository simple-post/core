import { recordFunnelEvent } from "@/lib/analytics/events";
import { prisma } from "@/lib/prisma";
import { ConflictError } from "@/lib/utils/errors";

import { allowances, pricingEnabled, type AccessPlan } from "./plans";
import { getBillingStatus, type BillingStatus } from "./subscriptions";

import type { Prisma } from "@prisma/client";
type Tx = Prisma.TransactionClient;

export function occupiesSeat(member: { role: string; approver: boolean }) {
  return member.role === "Admin" || member.role === "Editor" || member.approver;
}
export async function roster(tx: Tx, creatorId: string) {
  const rows = await tx.teamWorkspace.findMany({
    where: { creatorId },
    select: { id: true, members: { select: { userId: true, approver: true, role: true } } },
  });
  const users = new Set([
    creatorId,
    ...rows.flatMap((r) => r.members.filter((member) => occupiesSeat(member)).map((m) => m.userId)),
  ]);
  return { workspaces: rows.length, users };
}
async function deny(owner: string, resource: string, used: number, limit: number) {
  // The event foreign key cannot wait on our own payer row lock.
  void recordFunnelEvent(owner, "quota_denied", {
    channel: "billing",
    planAtTime: true,
    properties: { resource, used, limit },
  });
  throw new ConflictError(
    "Plan limit reached (" + resource + " " + used + "/" + limit + "). Free up capacity or change plans in Billing.",
    // The mobile apps state the limit in their own words, because they must not point to a purchase.
    "PLAN_LIMIT",
  );
}
// Acquire the owner's quota lock before the workspace lock. Recheck after waiting.
export async function checkTeam(
  tx: Tx,
  owner: string,
  request: { workspace: true } | { member: string | null; role: string; approver: boolean },
) {
  if (!pricingEnabled()) return;
  const billing = await getBillingStatus(owner, tx);
  if (billing.accessType === "self_hosted") return;
  if (!billing.active || !billing.plan) throw new ConflictError("The workspace owner needs an active plan.");
  const limits = allowances[billing.plan.key];
  const { workspaces, users } = await roster(tx, owner);
  if (workspaces + ("workspace" in request ? 1 : 0) > limits.workspaces)
    await deny(owner, "workspaces", workspaces, limits.workspaces);
  if (
    "member" in request &&
    occupiesSeat(request) &&
    (!request.member || !users.has(request.member)) &&
    users.size >= limits.seats
  )
    await deny(owner, "seats", users.size, limits.seats);
}

export async function ownerUsage(owner: string, plan: AccessPlan, tx: Tx = prisma, transfer?: string) {
  const now = new Date();
  const { mediaTotals } = await import("@/lib/media-library/service");
  const [members, voice, media, scheduled] = await Promise.all([
    roster(tx, owner),
    tx.videoVoiceoverGeneration.aggregate({
      where: { userId: owner, createdAt: { gte: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)) } },
      _sum: { seconds: true },
    }),
    mediaTotals(owner, plan.key, transfer),
    tx.post.count({ where: { userId: owner, status: "scheduled" } }),
  ]);
  return {
    seats: members.users.size,
    workspaces: members.workspaces,
    minutes: Math.ceil((voice._sum.seconds ?? 0) / 60),
    media,
    scheduled,
  };
}

async function checkPersistentLimits(
  owner: string,
  billing: BillingStatus,
  target: AccessPlan,
  usage: { seats: number; workspaces: number },
) {
  const limits = allowances[target.key];
  const resources: [string, number, number | null][] = [
    ["accounts", billing.usage.connectedAccounts, target.limits.socialAccounts],
    ["workspaces", usage.workspaces, limits.workspaces],
    ["seats", usage.seats, limits.seats],
  ];
  for (const [name, used, limit] of resources) if (limit !== null && used > limit) await deny(owner, name, used, limit);
}

// A trial or returning customer may already own teams and connections. Keep recovery
// independent of Gallery availability. Gallery blocks additional storage at the cap.
export async function assertCheckoutFits(owner: string, billing: BillingStatus, target: AccessPlan) {
  if (!pricingEnabled()) return;
  const { workspaces, users } = await roster(prisma, owner);
  await checkPersistentLimits(owner, billing, target, { workspaces, seats: users.size });
}

export async function assertFits(
  owner: string,
  billing: BillingStatus,
  target: AccessPlan,
  tx: Tx = prisma,
  transfer?: string,
) {
  if (!pricingEnabled()) return;
  const usage = await ownerUsage(owner, target, tx, transfer);
  await checkPersistentLimits(owner, billing, target, usage);
  const limit = allowances[target.key].storageGB * 1024;
  const used = Math.ceil(((usage.media?.storageBytes ?? 0) + (usage.media?.pendingBytes ?? 0)) / 1_048_576);
  if (used > limit) await deny(owner, "storageMiB", used, limit);
}
