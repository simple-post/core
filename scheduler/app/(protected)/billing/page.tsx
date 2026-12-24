"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import Link from "next/link";
import { useSearchParams } from "next/navigation";

import { ArrowLeftRight, CreditCard, ExternalLink, FileText, Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";

import { PlanSelection } from "@/components/billing/plan-selection";
import { HelpLink } from "@/components/help-link";
import { Navbar } from "@/components/navbar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { UiCopy } from "@/components/ui-copy";
import { useAccounts } from "@/hooks/use-accounts";
import { trackOnce } from "@/lib/analytics/plausible";
import type { ownerUsage } from "@/lib/billing/capacity";
import { DEFAULT_BILLING_DISPLAY_CURRENCY, type BillingDisplayCurrency } from "@/lib/billing/display-currency";
import {
  allowances,
  pricingEnabled,
  canRecoverSubscriptionPayment,
  getBillingPlanPrice,
  type PlanKey,
} from "@/lib/billing/plans";
import { getPlatformName } from "@/lib/config";
import { planName, subscriptionStatusLabel } from "@/lib/i18n/billing-display";
import type { Locale } from "@/lib/i18n/locales";
import type { SourceCopy } from "@/lib/i18n/source-copy";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

interface BillingPlan {
  key: PlanKey;
  name: string;
  price: string;
  prices: Record<BillingDisplayCurrency, string>;
  priceMonthly: number;
  description: string;
  featured?: boolean;
  limits: {
    socialAccounts: number | null;
    postsPerMonth: number;
    cliAccess: boolean;
    apiAccess: boolean;
  };
}

interface BillingTrial {
  status: "active" | "expired";
  startsAt: string;
  expiresAt: string;
  daysRemaining: number;
  postsPerPlatform: number;
  platformUsage: Record<string, number>;
}

interface BillingStatus {
  capacity?: Awaited<ReturnType<typeof ownerUsage>> | null;
  active: boolean;
  accessType: "stripe" | "complimentary" | "trial" | "self_hosted" | null;
  displayCurrency: BillingDisplayCurrency;
  plan: BillingPlan | null;
  subscription: {
    status: string;
    stripeSubscriptionId: string | null;
    interval?: "monthly" | "yearly";
    currentPeriodStart: string | null;
    currentPeriodEnd: string | null;
    cancelAtPeriodEnd: boolean;
    canceledAt: string | null;
    trialEndsAt: string | null;
  } | null;
  complimentaryAccess: {
    planKey: string;
    startsAt: string;
    expiresAt: string;
    source: string;
  } | null;
  trial: BillingTrial | null;
  usage: {
    connectedAccounts: number;
    postsThisPeriod: number;
    resetsAt?: string;
  };
  selfHosted?: boolean;
  cancellationFeedbackAvailable?: boolean;
}

async function parseApiError(response: Response, copy: SourceCopy): Promise<string> {
  const data = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
  return (
    data.error || data.message || copy("Request failed with status {{status, number}}", { status: response.status })
  );
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatDate(value: string | null, locale: Locale, copy: SourceCopy) {
  if (!value) return copy("Not available");
  return new Date(value).toLocaleDateString(locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function usagePercent(value: number, limit: number | null) {
  if (!limit) return 0;
  return Math.min(100, Math.round((value / limit) * 100));
}

/** A labelled usage bar. Every row in the usage grid uses this so they align. */
function UsageMeter({ label, used, limit }: { label: string; used: number; limit: number | null }) {
  const { copy, locale } = useUiCopy();
  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-3 text-sm">
        <span className="font-medium">{label}</span>
        <span className="text-muted-foreground">
          {used.toLocaleString(locale)} / {limit === null ? copy("Unlimited") : limit.toLocaleString(locale)}
        </span>
      </div>
      <Progress value={usagePercent(used, limit)} />
      {limit !== null && (
        <p className="text-xs text-muted-foreground">
          {copy("Remaining")} · {Math.max(0, limit - used).toLocaleString(locale)}
        </p>
      )}
    </div>
  );
}

export default function BillingPage() {
  const { copy, locale } = useUiCopy();
  const searchParams = useSearchParams();
  const checkout = searchParams.get("checkout");
  const checkoutSessionId = searchParams.get("session_id");
  const [checked, setChecked] = useState<Date>();
  const [billing, setBilling] = useState<BillingStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [finalizingCheckout, setFinalizingCheckout] = useState(false);
  const [portalLoading, setPortalLoading] = useState<"manage" | "invoices" | "recover" | null>(null);
  const { data: accounts = [] } = useAccounts();

  const loadBillingStatus = useCallback(async (): Promise<BillingStatus> => {
    const response = await fetch(pricingEnabled() ? "/api/billing/subscription?usage=1" : "/api/billing/subscription", {
      cache: "no-store",
    });
    if (!response.ok) {
      throw new Error(await parseApiError(response, copy));
    }
    return (await response.json()) as BillingStatus;
  }, [copy]);

  const finalizeCheckoutSession = useCallback(
    async (sessionId: string): Promise<BillingStatus> => {
      const response = await fetch("/api/billing/finalize-checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId }),
      });
      if (!response.ok) {
        throw new Error(await parseApiError(response, copy));
      }
      const result = (await response.json()) as BillingStatus & { analyticsConversion?: { plan: string } | null };
      if (result.analyticsConversion) {
        trackOnce(`paid:${sessionId}`, "Paid Subscription", result.analyticsConversion, true);
      }
      return result;
    },
    [copy],
  );

  const fetchBilling = useCallback(async () => {
    setLoading(true);
    try {
      setBilling(await loadBillingStatus());
      setChecked(new Date());
    } catch (error) {
      console.error("Failed to load billing:", error);
      toast.error(error instanceof Error ? error.message : copy("Failed to load billing"));
    } finally {
      setLoading(false);
    }
  }, [loadBillingStatus, copy]);

  useEffect(() => {
    let cancelled = false;

    async function loadInitialBilling() {
      const shouldFinalizeCheckout = checkout === "success";
      setLoading(true);
      setFinalizingCheckout(shouldFinalizeCheckout);

      try {
        const attempts = shouldFinalizeCheckout ? 6 : 1;
        let latestBilling: BillingStatus | null = null;

        for (let attempt = 0; attempt < attempts; attempt += 1) {
          if (shouldFinalizeCheckout && checkoutSessionId && attempt === 0) {
            try {
              latestBilling = await finalizeCheckoutSession(checkoutSessionId);
            } catch (finalizeError) {
              console.error("Failed to finalize Checkout Session:", finalizeError);
              latestBilling = await loadBillingStatus();
            }
          } else {
            latestBilling = await loadBillingStatus();
          }
          if (cancelled) return;

          setBilling(latestBilling);
          setChecked(new Date());
          if (latestBilling.active) break;

          if (attempt < attempts - 1) {
            await delay(attempt === 0 ? 650 : 900);
          }
        }
      } catch (error) {
        console.error("Failed to load billing:", error);
        toast.error(error instanceof Error ? error.message : copy("Failed to load billing"));
      } finally {
        if (!cancelled) {
          setLoading(false);
          setFinalizingCheckout(false);
        }
      }
    }

    void loadInitialBilling();

    return () => {
      cancelled = true;
    };
  }, [checkout, checkoutSessionId, finalizeCheckoutSession, loadBillingStatus, copy]);

  const openPortal = async (purpose: NonNullable<typeof portalLoading>) => {
    setPortalLoading(purpose);
    try {
      const response = await fetch("/api/billing/portal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ purpose }),
      });
      if (!response.ok) {
        throw new Error(await parseApiError(response, copy));
      }

      const data = (await response.json()) as { url?: string };
      if (!data.url) {
        throw new Error(copy("Stripe did not return a portal URL"));
      }

      window.location.href = data.url;
    } catch (error) {
      console.error("Failed to open Stripe portal:", error);
      toast.error(error instanceof Error ? error.message : copy("Failed to open Stripe portal"));
      setPortalLoading(null);
    }
  };

  const plan = billing?.plan ?? null;
  const displayCurrency = billing?.displayCurrency ?? DEFAULT_BILLING_DISPLAY_CURRENCY;
  const accountLimit = plan?.limits.socialAccounts ?? null;
  const postLimit = plan?.limits.postsPerMonth ?? null;
  const isComplimentary = billing?.accessType === "complimentary";
  const isTrial = billing?.accessType === "trial";
  const trial = billing?.trial ?? null;
  // Platforms worth a usage row: everything connected now, plus anything already
  // charged, so posting to an account that was later disconnected still shows.
  const connectedPlatforms = useMemo(() => {
    const platforms = new Set(accounts.map((account) => account.platform));
    for (const platform of Object.keys(trial?.platformUsage ?? {})) {
      platforms.add(platform);
    }
    return [...platforms].sort();
  }, [accounts, trial]);

  if (billing?.selfHosted) {
    return (
      <div className="min-h-screen bg-background">
        <Navbar />
        <main className="mx-auto flex min-h-[calc(100vh-3.5rem)] max-w-xl flex-col items-center justify-center px-6 text-center">
          <div className="rounded-2xl border border-border bg-card p-6">
            <h1 className="text-lg font-semibold tracking-[-0.025em]">{copy("Billing is disabled")}</h1>
            <p className="mt-2 text-sm leading-6 text-muted-foreground">
              {copy("This instance runs in self-hosted mode, so there is no subscription to manage.")}{" "}
            </p>
            <Button asChild className="mt-5">
              <Link href="/">{copy("Back to the app")}</Link>
            </Button>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <Navbar />
      <main className="mx-auto max-w-4xl px-[clamp(18px,4vw,48px)] py-6">
        <div className="mb-6 animate-reveal">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="section-kicker !mb-0">
                <span className="section-kicker-dot" />
                <span className="section-kicker-label">{copy("Subscription")}</span>
              </div>
              <span className="h-3 w-px bg-border" />
              <HelpLink path="/billing">{copy("Plans, allowances, and expiry")}</HelpLink>
              <h1 className="text-xl font-semibold tracking-[-0.025em] text-foreground">
                <UiCopy
                  source="Plan and <part1>billing</part1>"
                  components={{ part1: <span className="text-primary" /> }}
                />
              </h1>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={fetchBilling}
              disabled={loading}
              className="gap-2">
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
              <span className="hidden sm:inline">{copy("Refresh")}</span>
            </Button>
          </div>
        </div>

        {!loading && billing?.cancellationFeedbackAvailable && (
          <p className="mb-5 rounded-xl border border-border bg-card p-4 text-sm">
            <a
              href="mailto:support@simplepost.social?subject=SimplePost%20cancellation%20feedback"
              className="text-primary underline underline-offset-4">
              {copy("If you have a minute, could you tell me why you canceled?")}
            </a>
            <span className="ms-2 text-muted-foreground">Vlad</span>
          </p>
        )}

        {loading ? (
          finalizingCheckout ? (
            <div className="rounded-2xl border border-border bg-card p-8">
              <div className="flex items-center gap-3">
                <Loader2 className="h-5 w-5 animate-spin text-primary" />
                <div>
                  <h2 className="text-lg font-semibold tracking-[-0.025em]">{copy("Finishing setup")}</h2>
                  <p className="mt-1 text-sm text-muted-foreground">{copy("Your plan will be ready in a moment.")}</p>
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-2xl border border-border bg-card p-8 animate-pulse">
              <div className="h-5 w-32 rounded bg-secondary" />
              <div className="mt-5 h-10 w-56 rounded bg-secondary" />
              <div className="mt-8 h-24 rounded bg-secondary" />
            </div>
          )
        ) : canRecoverSubscriptionPayment(billing?.subscription) ? (
          <section className="rounded-2xl border border-border bg-card p-6 sm:p-8">
            <h2 className="text-xl font-semibold text-foreground">{copy("Payment needs attention")}</h2>
            <p className="mb-5 mt-2 text-sm text-muted-foreground">
              {copy("Open Stripe to pay your invoice or update your payment method.")}
            </p>
            <Button type="button" onClick={() => openPortal("recover")} disabled={portalLoading !== null}>
              {portalLoading === "recover" && <Loader2 className="h-4 w-4 animate-spin" />}
              {portalLoading === "recover" ? copy("Opening...") : copy("Resolve payment")}
            </Button>
          </section>
        ) : !billing?.active || !plan ? (
          <section className="rounded-2xl border border-border bg-card p-6 sm:p-8">
            <PlanSelection
              embedded
              title={trial ? copy("Your free trial has ended") : copy("Choose a plan to use SimplePost")}
              description={
                trial
                  ? copy(
                      "Your trial ran out on {{date}}. Your posts and connected accounts are still here. Pick a plan to start scheduling again.",
                      { date: formatDate(trial.expiresAt, locale, copy) },
                    )
                  : undefined
              }
              displayCurrency={displayCurrency}
            />
          </section>
        ) : (
          <div className="space-y-5">
            <section className="rounded-2xl border border-border bg-card p-6 sm:p-8 animate-reveal animate-reveal-delay-1">
              <div className="flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <div className="section-kicker">
                    <span className="section-kicker-dot" />
                    <span className="section-kicker-label">
                      {isTrial
                        ? copy("Free trial")
                        : isComplimentary
                          ? copy("Complimentary access")
                          : copy("Current plan")}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    {/* The kicker above already says copy("Free trial"), so name the
                        benefit here instead of repeating it. */}
                    <h2 className="text-2xl font-semibold tracking-[-0.025em]">
                      {isTrial ? copy("All features unlocked") : planName(plan.name, copy)}
                    </h2>
                    <Badge variant="outline" className="border-primary/40 text-primary">
                      {isTrial
                        ? trial && trial.daysRemaining <= 1
                          ? copy("Ends today")
                          : copy("{{count}} days left", { count: trial?.daysRemaining ?? 0 })
                        : isComplimentary
                          ? copy("Complimentary")
                          : subscriptionStatusLabel(billing.subscription?.status ?? "active", copy)}
                    </Badge>
                    {!isTrial && !isComplimentary && billing.subscription?.cancelAtPeriodEnd ? (
                      <Badge variant="outline" className="border-destructive/50 text-destructive">
                        {copy("Cancels at period end")}{" "}
                      </Badge>
                    ) : null}
                  </div>
                  <p className="mt-2 text-sm text-muted-foreground">
                    {isTrial
                      ? copy(
                          "Every feature is unlocked through {{date}}, with {{count}} posts per platform. No credit card required.",
                          {
                            date: formatDate(trial?.expiresAt ?? null, locale, copy),
                            count: trial?.postsPerPlatform ?? 0,
                          },
                        )
                      : isComplimentary
                        ? copy("Your {{plan}} plan is complimentary through {{date}}. No payment method is required.", {
                            plan: planName(plan.name, copy),
                            date: formatDate(billing.complimentaryAccess?.expiresAt ?? null, locale, copy),
                          })
                        : billing.subscription?.interval === "yearly"
                          ? copy("{{price}} / year · Current period ends {{date}}", {
                              price: getBillingPlanPrice(plan, displayCurrency, "yearly"),
                              date: formatDate(billing.subscription.currentPeriodEnd, locale, copy),
                            })
                          : copy("{{price}} / month · Current period ends {{date}}", {
                              price: getBillingPlanPrice(plan, displayCurrency),
                              date: formatDate(billing.subscription?.currentPeriodEnd ?? null, locale, copy),
                            })}
                  </p>
                </div>

                {/* items-start keeps every child at its own content width, so a
                    long helper line can never stretch the buttons above it. */}
                <div className="flex shrink-0 flex-col items-start gap-2">
                  {isTrial ? (
                    <>
                      <Button asChild className="gap-2">
                        <a href="#plans">
                          <UiCopy
                            source="<part1></part1>Choose a plan"
                            components={{ part1: <CreditCard className="h-4 w-4" /> }}
                          />
                        </a>
                      </Button>
                      <p className="max-w-56 text-xs leading-5 text-muted-foreground">
                        {copy("Subscribing lifts the trial limits right away.")}{" "}
                      </p>
                    </>
                  ) : isComplimentary ? (
                    <>
                      <Button asChild className="gap-2">
                        <Link href="/subscribe">
                          <UiCopy
                            source="<part1></part1>Start a paid subscription"
                            components={{ part1: <CreditCard className="h-4 w-4" /> }}
                          />
                        </Link>
                      </Button>
                      <p className="max-w-56 text-xs leading-5 text-muted-foreground">
                        {copy(
                          "Optional. Your complimentary access stays active until you subscribe or it expires.",
                        )}{" "}
                      </p>
                    </>
                  ) : (
                    // Three related actions read better as an even stack than at
                    // three different content widths.
                    <div className="flex w-56 flex-col gap-2">
                      <Button asChild className="justify-start gap-2">
                        <Link href="/billing/plans">
                          <UiCopy
                            source="<part1></part1>Change plan"
                            components={{ part1: <ArrowLeftRight className="h-4 w-4" /> }}
                          />
                        </Link>
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => openPortal("manage")}
                        disabled={portalLoading !== null}
                        className="justify-start gap-2">
                        {portalLoading === "manage" ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <ExternalLink className="h-4 w-4" />
                        )}
                        <span>{portalLoading === "manage" ? copy("Opening...") : copy("Manage subscription")}</span>
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => openPortal("invoices")}
                        disabled={portalLoading !== null}
                        className="justify-start gap-2">
                        {portalLoading === "invoices" ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <FileText className="h-4 w-4" />
                        )}
                        <span>{portalLoading === "invoices" ? copy("Opening...") : copy("Invoices")}</span>
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            </section>

            <section className="rounded-2xl border border-border bg-card p-6 sm:p-8 animate-reveal animate-reveal-delay-2">
              <div className="section-kicker">
                <span className="section-kicker-dot" />
                <span className="section-kicker-label">{copy("Usage")}</span>
              </div>
              <div className="mb-5 space-y-1 text-sm text-muted-foreground">
                <p>
                  {copy(
                    "Usage includes personal connections and team connections billed to you. Each connection counts separately.",
                  )}
                </p>
                {isTrial && (
                  <p>
                    {copy("Scheduled posts count toward your trial limits.")}{" "}
                    {copy("Each selected account uses one post on its platform. Drafts are free.")}
                  </p>
                )}
                {checked && (
                  <p>
                    {copy("Last updated")} · {checked.toLocaleString(locale)}
                  </p>
                )}
              </div>
              {/* One meter shape for every row, so labels and bars line up across
                  the columns no matter how many platforms are listed. */}
              <div className="grid gap-5 sm:grid-cols-2">
                <UsageMeter
                  label={copy("Social accounts")}
                  used={billing.usage.connectedAccounts}
                  limit={accountLimit}
                />
                {isTrial && trial ? (
                  connectedPlatforms.map((platform) => (
                    <UsageMeter
                      key={platform}
                      label={copy("{{platform}} posts", { platform: getPlatformName(platform) })}
                      used={trial.platformUsage[platform] ?? 0}
                      limit={trial.postsPerPlatform}
                    />
                  ))
                ) : (
                  <UsageMeter
                    label={copy("Posts this period")}
                    used={billing.usage.postsThisPeriod}
                    limit={postLimit}
                  />
                )}
              </div>
              {pricingEnabled() && plan && billing.capacity && (
                <div className="mt-5 grid gap-5 sm:grid-cols-2">
                  <UsageMeter label={copy("Seats")} used={billing.capacity.seats} limit={allowances[plan.key].seats} />
                  <UsageMeter
                    label={copy("Shared workspaces")}
                    used={billing.capacity.workspaces}
                    limit={allowances[plan.key].workspaces}
                  />
                  {billing.capacity.media && (
                    <>
                      <UsageMeter
                        label={copy("Media (MiB)")}
                        used={Math.ceil(
                          (billing.capacity.media.storageBytes + billing.capacity.media.pendingBytes) / 1_048_576,
                        )}
                        limit={allowances[plan.key].storageGB * 1024}
                      />
                      <UsageMeter
                        label={copy("AI analyses")}
                        used={billing.capacity.media.analyses}
                        limit={allowances[plan.key].analyses}
                      />
                    </>
                  )}
                  {!isTrial && (
                    <UsageMeter
                      label={copy("Voiceover minutes")}
                      used={billing.capacity.minutes}
                      limit={allowances[plan.key].minutes}
                    />
                  )}
                  {billing.usage.resetsAt && (
                    <p className="text-sm">
                      {copy("Post allowance resets {{date}}", {
                        date: formatDate(billing.usage.resetsAt, locale, copy),
                      })}
                    </p>
                  )}
                </div>
              )}
              {billing.capacity === null && <p role="status">{copy("Usage unavailable. Try again later.")}</p>}
              {isTrial && connectedPlatforms.length === 0 ? (
                <p className="mt-4 text-sm text-muted-foreground">
                  {copy("Connect a social account to start using your {{count}} posts per platform.", {
                    count: trial?.postsPerPlatform ?? 0,
                  })}
                </p>
              ) : null}
            </section>

            {isTrial ? (
              <section
                id="plans"
                className="scroll-mt-28 rounded-2xl border border-border bg-card p-6 sm:p-8 animate-reveal animate-reveal-delay-2 lg:scroll-mt-20">
                <PlanSelection
                  embedded
                  title={copy("Choose the plan that fits")}
                  description={copy(
                    "Upgrade whenever you are ready. Your paid plan starts immediately and everything you connected during the trial stays in place.",
                  )}
                  displayCurrency={displayCurrency}
                />
              </section>
            ) : null}
          </div>
        )}
      </main>
    </div>
  );
}
