import { getActivePaidPlanKey } from "@/lib/billing/subscriptions";

import { linkedinNativeHistoryEnabled } from "./linkedin";

export async function getNativeScanPolicy(userId: string) {
  const plan = await getActivePaidPlanKey(userId);
  return {
    automaticHours: plan === "pro" ? 6 : plan === "advanced" ? 24 : null,
    linkedinEnabled: linkedinNativeHistoryEnabled(),
  };
}
