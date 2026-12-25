"use client";

import { useCallback, useEffect, useState } from "react";

import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { trackBrowserFunnelEvent } from "@/lib/analytics/browser-events";
import { startPlanCheckout } from "@/lib/billing/checkout-client";
import { DEFAULT_BILLING_DISPLAY_CURRENCY, type BillingDisplayCurrency } from "@/lib/billing/display-currency";
import { pricingEnabled, type Interval, type PlanKey } from "@/lib/billing/plans";
import { planName } from "@/lib/i18n/billing-display";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

import { IntervalChoice } from "./interval";
import { EveryPlanIncludes, PLAN_ACTION, PlanGrid } from "./plan-grid";

interface PlanSelectionProps {
  title?: string;
  description?: string;
  displayCurrency?: BillingDisplayCurrency;
  initialInterval?: Interval;
  selectedPlanKey?: PlanKey | null;
  /**
   * Drop the page-level width and padding so the grid can sit inside an
   * existing card or section instead of owning the page.
   */
  embedded?: boolean;
}

export function PlanSelection({
  title,
  description,
  displayCurrency = DEFAULT_BILLING_DISPLAY_CURRENCY,
  initialInterval = "monthly",
  selectedPlanKey = null,
  embedded = false,
}: PlanSelectionProps) {
  const { copy } = useUiCopy();
  const [interval, setInterval] = useState<Interval>(pricingEnabled() ? initialInterval : "monthly");
  useEffect(() => {
    trackBrowserFunnelEvent("plan_viewed", selectedPlanKey ?? undefined, interval);
  }, [selectedPlanKey, interval]);

  const [loadingPlan, setLoadingPlan] = useState<PlanKey | null>(null);

  const startCheckout = useCallback(
    async (planKey: PlanKey) => {
      setLoadingPlan(planKey);
      try {
        await startPlanCheckout(planKey, copy, interval);
      } catch (error) {
        console.error("Failed to start checkout:", error);
        toast.error(error instanceof Error ? error.message : copy("Failed to start checkout"));
        setLoadingPlan(null);
      }
    },
    [copy, interval],
  );

  return (
    <section className={embedded ? "w-full" : "mx-auto w-full max-w-6xl px-[clamp(18px,4vw,48px)] py-10 sm:py-12"}>
      <div className={embedded ? "mb-5 max-w-2xl" : "mb-7 max-w-2xl"}>
        <div className="section-kicker">
          <span className="section-kicker-dot" />
          <span className="section-kicker-label">{copy("Subscription")}</span>
        </div>
        {embedded ? (
          <h2 className="text-xl font-semibold tracking-[-0.025em] text-foreground">
            {title ?? copy("Choose your SimplePost plan")}
          </h2>
        ) : (
          <h1 className="text-2xl font-semibold tracking-[-0.025em] text-foreground sm:text-3xl">
            {title ?? copy("Choose your SimplePost plan")}
          </h1>
        )}
        <p className="mt-3 text-sm leading-6 text-muted-foreground">
          {description ??
            copy("A subscription is required to use the scheduler. Pick a plan to continue in Stripe Checkout.")}
        </p>
      </div>

      <EveryPlanIncludes />
      <IntervalChoice value={interval} onChange={setInterval} />
      <PlanGrid
        interval={interval}
        displayCurrency={displayCurrency}
        action={(plan) => {
          const loading = loadingPlan === plan.key;
          return (
            <Button
              type="button"
              variant={plan.key === selectedPlanKey ? "default" : "outline"}
              onClick={() => startCheckout(plan.key)}
              disabled={loadingPlan !== null}
              className={PLAN_ACTION}>
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {/* Translation can replace text nodes; keep a stable element beside the spinner. */}
              <span>
                {loading ? copy("Opening Stripe...") : copy("Choose {{plan}}", { plan: planName(plan.name, copy) })}
              </span>
            </Button>
          );
        }}
      />
    </section>
  );
}
