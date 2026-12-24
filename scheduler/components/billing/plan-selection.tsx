"use client";

import { useCallback, useEffect, useState } from "react";

import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { trackBrowserFunnelEvent } from "@/lib/analytics/browser-events";
import { startPlanCheckout } from "@/lib/billing/checkout-client";
import { DEFAULT_BILLING_DISPLAY_CURRENCY, type BillingDisplayCurrency } from "@/lib/billing/display-currency";
import { pricingEnabled, type Interval, BILLING_PLANS, getBillingPlanPrice, type PlanKey } from "@/lib/billing/plans";
import { planName, planDescription, accountLimit, postLimit } from "@/lib/i18n/billing-display";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

import { IntervalChoice, Included } from "./interval";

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
  const { copy, locale } = useUiCopy();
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

      <IntervalChoice value={interval} onChange={setInterval} />
      <div className={pricingEnabled() ? "grid gap-4 sm:grid-cols-2 xl:grid-cols-4" : "grid gap-4 lg:grid-cols-3"}>
        {BILLING_PLANS.map((plan) => {
          const loading = loadingPlan === plan.key;
          return (
            <article
              key={plan.key}
              className={`relative flex h-full flex-col rounded-2xl border p-6 ${
                plan.key === selectedPlanKey || plan.featured
                  ? "border-primary/50 bg-primary/10"
                  : "border-border bg-card"
              }`}>
              {plan.featured ? (
                <Badge className="absolute end-5 top-5 bg-primary text-primary-foreground hover:bg-primary">
                  {copy("Popular")}{" "}
                </Badge>
              ) : null}

              <h2 className="text-xl font-semibold tracking-[-0.025em] text-foreground">{planName(plan.name, copy)}</h2>
              <p className="mt-2 min-h-10 text-sm leading-5 text-muted-foreground">
                {planDescription(plan.description, copy)}
              </p>
              <p className="mt-6 flex items-baseline gap-1.5">
                <span className="text-4xl font-semibold tracking-[-0.04em] text-foreground">
                  {getBillingPlanPrice(plan, displayCurrency, interval)}
                </span>
                <span className="text-sm text-muted-foreground">
                  {interval === "yearly" ? copy("/ year") : copy("/ month")}
                </span>
              </p>

              <div className="my-6 grid gap-3 rounded-xl border border-border bg-background/70 p-4">
                <div className="flex items-center justify-between gap-3 text-sm">
                  <span className="text-muted-foreground">{copy("Social accounts")}</span>
                  <span className="font-medium text-foreground">{accountLimit(plan, locale, copy)}</span>
                </div>
                <div className="flex items-center justify-between gap-3 text-sm">
                  <span className="text-muted-foreground">{copy("Posts per month")}</span>
                  <span className="font-medium text-foreground">{postLimit(plan, locale, copy)}</span>
                </div>
              </div>

              <Included plan={plan} />
              <Button
                type="button"
                onClick={() => startCheckout(plan.key)}
                disabled={loadingPlan !== null}
                className="mt-auto gap-2">
                {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {/* Translation can replace text nodes; keep a stable element beside the spinner. */}
                <span>
                  {loading ? copy("Opening Stripe...") : copy("Choose {{plan}}", { plan: planName(plan.name, copy) })}
                </span>
              </Button>
            </article>
          );
        })}
      </div>
    </section>
  );
}
