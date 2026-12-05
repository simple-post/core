"use client";

import Link from "next/link";

import { TrialBannerView } from "@/components/visual/trial-banner";
import { useBillingStatus } from "@/hooks/use-billing";

export function TrialBanner() {
  const { data: billing } = useBillingStatus();
  return (
    <TrialBannerView
      trial={billing?.accessType === "trial" ? (billing.trial ?? null) : null}
      planLink={<Link href="/billing/plans" />}
    />
  );
}
