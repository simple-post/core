import { getActivePaidPlanKey } from "@/lib/billing/subscriptions";

import { linkedinNativeHistoryEnabled } from "./linkedin";

import type { Prisma } from "@prisma/client";

export async function getNativeScanPolicy(userId: string, tx?: Prisma.TransactionClient) {
  const plan = await getActivePaidPlanKey(userId, tx);
  return {
    automaticHours: plan === "pro" ? 6 : plan === "advanced" ? 24 : null,
    linkedinEnabled: linkedinNativeHistoryEnabled(),
  };
}
