import type { PlanKey } from "@/lib/billing/plans";
import { getActivePaidPlanKey } from "@/lib/billing/subscriptions";

import { linkedinNativeHistoryEnabled } from "./linkedin";

import type { Prisma } from "@prisma/client";

const AUTOMATIC_HOURS: Record<PlanKey, number | null> = {
  basic: null,
  starter: null,
  advanced: 24,
  creator: 24,
  pro: 6,
  studio: 6,
  agency: 6,
};

export async function getNativeScanPolicy(userId: string, tx?: Prisma.TransactionClient) {
  const plan = await getActivePaidPlanKey(userId, tx);
  return {
    automaticHours: plan ? AUTOMATIC_HOURS[plan] : null,
    linkedinEnabled: linkedinNativeHistoryEnabled(),
  };
}
