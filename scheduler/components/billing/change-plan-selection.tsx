"use client";

import { useEffect, useState } from "react";

import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { ownerUsage } from "@/lib/billing/capacity";
import { DEFAULT_BILLING_DISPLAY_CURRENCY, type BillingDisplayCurrency } from "@/lib/billing/display-currency";
import {
  pricingEnabled,
  type Interval,
  allowances,
  getBillingPlanPrice,
  getPlanByKey,
  type PlanKey,
} from "@/lib/billing/plans";
import { planName, accountLimit, postLimit } from "@/lib/i18n/billing-display";
import type { SourceCopy } from "@/lib/i18n/source-copy";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

import { IntervalChoice } from "./interval";
import { EveryPlanIncludes, PLAN_ACTION, PlanGrid } from "./plan-grid";

interface BillingStatusResponse {
  active: boolean;
  displayCurrency: BillingDisplayCurrency;
  plan: {
    key: PlanKey;
  } | null;
}

interface ChangePlanSelectionProps {
  capacity?: Awaited<ReturnType<typeof ownerUsage>> | null;
  usage?: { connectedAccounts: number; postsThisPeriod: number };
  currentInterval?: Interval;
  currentPlanKey: PlanKey;
  displayCurrency?: BillingDisplayCurrency;
  onPlanChanged?: (billing: BillingStatusResponse) => void;
}

async function parseApiError(response: Response, copy: SourceCopy): Promise<string> {
  const data = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
  return data.error || data.message || copy("Request failed with status {{status}}", { status: response.status });
}

export function ChangePlanSelection({
  usage,
  capacity,
  currentInterval = "monthly",
  currentPlanKey,
  displayCurrency = DEFAULT_BILLING_DISPLAY_CURRENCY,
  onPlanChanged,
}: ChangePlanSelectionProps) {
  const { copy, locale } = useUiCopy();
  const [selectedPlanKey, setSelectedPlanKey] = useState<PlanKey>(currentPlanKey);
  const [pendingPlanKey, setPendingPlanKey] = useState<PlanKey | null>(null);
  const [interval, setInterval] = useState<Interval>(pricingEnabled() ? currentInterval : "monthly");
  const [loadingPlan, setLoadingPlan] = useState<PlanKey | null>(null);

  useEffect(() => {
    setSelectedPlanKey(currentPlanKey);
  }, [currentPlanKey]);

  const currentPlan = getPlanByKey(selectedPlanKey);
  const pendingPlan = getPlanByKey(pendingPlanKey);

  const projected = pendingPlan ? allowances[pendingPlan.key] : null;
  const totals: [string, number, number | null, boolean][] =
    capacity && usage && pendingPlan && projected
      ? [
          [copy("Social accounts"), usage.connectedAccounts, pendingPlan.limits.socialAccounts, true],
          [copy("Posts this period"), usage.postsThisPeriod, pendingPlan.limits.postsPerMonth, false],
          [copy("Scheduled"), capacity.scheduled, null, false],
          [copy("Seats"), capacity.seats, projected.seats, true],
          [copy("Shared workspaces"), capacity.workspaces, projected.workspaces, true],
          [copy("Voiceover minutes"), capacity.minutes, projected.minutes, false],
        ]
      : [];
  if (capacity?.media && projected)
    totals.push(
      [
        copy("Media (MiB)"),
        Math.ceil((capacity.media.storageBytes + capacity.media.pendingBytes) / 1_048_576),
        projected.storageGB * 1024,
        true,
      ],
      [copy("AI analyses"), capacity.media.analyses, projected.analyses, false],
    );
  const blocked =
    pendingPlanKey !== selectedPlanKey &&
    totals.some(([, used, max, required]) => required && max !== null && used > max);
  const isCurrent = (planKey: PlanKey) => selectedPlanKey === planKey && interval === currentInterval;
  const getActionVerb = (planKey: PlanKey) => {
    const plan = getPlanByKey(planKey);
    if (!currentPlan || !plan) return "Change";
    if (plan.priceMonthly > currentPlan.priceMonthly) return "Upgrade";
    if (plan.priceMonthly < currentPlan.priceMonthly) return "Downgrade";
    return "Change";
  };

  const changePlan = async (planKey: PlanKey) => {
    if (planKey === selectedPlanKey && interval === currentInterval) return;

    setLoadingPlan(planKey);
    try {
      const response = await fetch("/api/billing/change-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ planKey, interval }),
      });

      if (!response.ok) {
        throw new Error(await parseApiError(response, copy));
      }

      const data = (await response.json()) as BillingStatusResponse;
      setSelectedPlanKey(data.plan?.key ?? planKey);
      onPlanChanged?.(data);
      toast.success(copy("Plan updated"));
    } catch (error) {
      console.error("Failed to update plan:", error);
      toast.error(error instanceof Error ? error.message : copy("Failed to update plan"));
    } finally {
      setLoadingPlan(null);
    }
  };

  return (
    <section className="mx-auto w-full max-w-6xl px-[clamp(18px,4vw,48px)] py-10 sm:py-12">
      <div className="mb-7 max-w-2xl">
        <div className="section-kicker">
          <span className="section-kicker-dot" />
          <span className="section-kicker-label">{copy("Subscription")}</span>
        </div>
        <h1 className="text-2xl font-semibold tracking-[-0.025em] text-foreground sm:text-3xl">
          {copy("Change your SimplePost plan")}{" "}
        </h1>
        {currentPlan && (
          // Older plans are no longer in the list below, so name the current one here.
          <p className="mt-3 text-sm font-medium text-foreground">
            {copy("Current plan")} · {planName(currentPlan.name, copy)} ·{" "}
            {getBillingPlanPrice(currentPlan, displayCurrency, currentInterval)}{" "}
            {currentInterval === "yearly" ? copy("/ year") : copy("/ month")}
          </p>
        )}
        <p className="mt-3 text-sm leading-6 text-muted-foreground">
          {copy(
            "Choose a plan. Changing billing frequency may charge you immediately. Upgrades and downgrades are applied in Stripe and reflected here immediately.",
          )}{" "}
        </p>
      </div>

      <EveryPlanIncludes />
      <IntervalChoice value={interval} onChange={setInterval} />
      <PlanGrid
        interval={interval}
        displayCurrency={displayCurrency}
        badge={(plan) => (plan.key === selectedPlanKey ? <Badge variant="outline">{copy("Current")}</Badge> : null)}
        action={(plan) => {
          const loading = loadingPlan === plan.key;
          const actionVerb = getActionVerb(plan.key);
          const name = planName(plan.name, copy);
          return (
            <Button
              type="button"
              variant="outline"
              onClick={() => setPendingPlanKey(plan.key)}
              disabled={loadingPlan !== null || isCurrent(plan.key)}
              className={PLAN_ACTION}>
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              <span>
                {isCurrent(plan.key)
                  ? copy("Current plan")
                  : loading
                    ? copy("Updating...")
                    : actionVerb === "Upgrade"
                      ? copy("Upgrade to {{plan}}", { plan: name })
                      : actionVerb === "Downgrade"
                        ? copy("Downgrade to {{plan}}", { plan: name })
                        : copy("Change to {{plan}}", { plan: name })}
              </span>
            </Button>
          );
        }}
      />

      <AlertDialog
        open={pendingPlanKey !== null}
        onOpenChange={(open) => {
          if (!open) setPendingPlanKey(null);
        }}>
        <AlertDialogContent className="max-h-[90vh] overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingPlan && getActionVerb(pendingPlan.key) === "Upgrade"
                ? copy("Confirm upgrade")
                : pendingPlan && getActionVerb(pendingPlan.key) === "Downgrade"
                  ? copy("Confirm downgrade")
                  : copy("Confirm plan change")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pendingPlan && currentPlan
                ? copy(
                    "Your plan will change from {{current}} to {{pending}}. Stripe will apply any prorations automatically.",
                    { current: planName(currentPlan.name, copy), pending: planName(pendingPlan.name, copy) },
                  )
                : copy("Your subscription will be updated in Stripe.")}
            </AlertDialogDescription>
          </AlertDialogHeader>

          {pendingPlan ? (
            <div className="rounded-xl border border-border bg-secondary p-4 text-sm">
              <div className="flex items-center justify-between gap-3">
                <span className="font-medium">{planName(pendingPlan.name, copy)}</span>
                <span className="text-muted-foreground">
                  {getBillingPlanPrice(pendingPlan, displayCurrency, interval)}{" "}
                  {interval === "yearly" ? copy("/ year") : copy("/ month")}
                </span>
              </div>
              <div className="mt-3 grid gap-2">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-muted-foreground">{copy("Social accounts")}</span>
                  <span>{accountLimit(pendingPlan, locale, copy)}</span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-muted-foreground">{copy("Posts per month")}</span>
                  <span>{postLimit(pendingPlan, locale, copy)}</span>
                </div>
              </div>
            </div>
          ) : null}

          {totals.length > 0 && (
            <div className="grid gap-1 text-sm">
              {totals.map(([label, used, max]) => (
                <div
                  key={label}
                  className={
                    max !== null && used > max
                      ? "flex justify-between font-semibold text-destructive"
                      : "flex justify-between"
                  }>
                  <span>{label}</span>
                  <span>
                    {used.toLocaleString(locale)}
                    {max === null ? "" : " / " + max.toLocaleString(locale)}
                  </span>
                </div>
              ))}
              {blocked && (
                <a href="/billing" className="underline">
                  {copy("Manage subscription")}
                </a>
              )}
            </div>
          )}
          {capacity === null && <p>{copy("Usage unavailable. Try again later.")}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={loadingPlan !== null}>{copy("Cancel")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={!pendingPlan || blocked || loadingPlan !== null}
              onClick={() => {
                if (pendingPlan) {
                  void changePlan(pendingPlan.key);
                }
              }}>
              {pendingPlan && getActionVerb(pendingPlan.key) === "Upgrade"
                ? copy("Upgrade plan")
                : pendingPlan && getActionVerb(pendingPlan.key) === "Downgrade"
                  ? copy("Downgrade plan")
                  : pendingPlan
                    ? copy("Change plan")
                    : copy("Confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
