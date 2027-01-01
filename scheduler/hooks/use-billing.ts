"use client";

import { useQuery } from "@tanstack/react-query";

import { useSession } from "@/lib/auth/auth-client";
import type { BillingDisplayCurrency } from "@/lib/billing/display-currency";
import { isExpiredTrialReadOnly } from "@/lib/billing/read-only";
import type { BillingStatus } from "@/lib/billing/subscriptions";
import type { SourceCopy } from "@/lib/i18n/source-copy";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { queryKeys } from "@/lib/query-client";
import { ApiResponseError } from "@/lib/utils/api-response-error";

/** Shape of `GET /api/billing/subscription`: the billing status plus request-derived extras. */
export interface BillingStatusResponse extends BillingStatus {
  displayCurrency: BillingDisplayCurrency;
  selfHosted?: boolean;
}

async function fetchBillingStatus(
  copy: SourceCopy,
  recheckSession: () => Promise<void>,
): Promise<BillingStatusResponse> {
  const response = await fetch("/api/billing/subscription", { cache: "no-store" });
  if (!response.ok) {
    // SubscriptionGate renders this message, so keep the server's wording.
    const data = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
    // Recheck once per shared query. The protected layout restores the login
    // form at the current URL if the session has expired.
    if (response.status === 401) await recheckSession();
    throw new ApiResponseError(
      data,
      data?.message || copy("Request failed with status {{status}}", { status: response.status }),
      response.status,
    );
  }
  return (await response.json()) as BillingStatusResponse;
}

/**
 * Billing status for UI that reacts to the plan (trial banners, per-platform
 * allowance on the compose form). Kept short-lived because posting changes the
 * trial usage numbers this returns.
 */
export function useBillingStatus() {
  const { copy } = useUiCopy();
  const { refetch } = useSession();
  return useQuery({
    queryKey: queryKeys.billing,
    queryFn: () => fetchBillingStatus(copy, () => refetch({ query: { disableCookieCache: true } })),
    staleTime: 30 * 1000,
    // A staleTime alone never refreshes an already mounted dashboard. Keep
    // access current across trial expiry and returning from Stripe/another tab.
    refetchInterval: (query) => (query.state.data?.selfHosted ? false : 60_000),
    refetchOnWindowFocus: "always",
  });
}

export function useWorkspaceReadOnly(): boolean {
  return isExpiredTrialReadOnly(useBillingStatus().data);
}
