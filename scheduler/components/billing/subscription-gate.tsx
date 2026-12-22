"use client";

import { createContext, useContext, useEffect, type ReactNode } from "react";

import { usePathname, useRouter, useSearchParams } from "next/navigation";

import { ConnectionReturn, connectionReturnPlatform } from "@/components/accounts/connection-return";
import { PlanSelection } from "@/components/billing/plan-selection";
import { TrialExpiredDialog } from "@/components/billing/trial-expired-dialog";
import { Navbar } from "@/components/navbar";
import { Button } from "@/components/ui/button";
import { useWorkspaceIndex } from "@/components/workspaces/switcher";
import { useBillingStatus } from "@/hooks/use-billing";
import { useFeatures } from "@/hooks/use-features";
import { trackOnce } from "@/lib/analytics/plausible";
import { useSession } from "@/lib/auth/auth-client";
import { isExpiredTrialReadOnly } from "@/lib/billing/read-only";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

const SelfHostedContext = createContext(false);

/** True when the instance runs with SELF_HOSTED=true and billing is disabled. */
export function useSelfHosted(): boolean {
  return useContext(SelfHostedContext);
}

const UNGATED_PATHS = new Set(["/subscribe", "/billing", "/billing/plans", "/workspaces"]);

function ReadOnlyRedirect({ href }: { href: string }) {
  const router = useRouter();
  useEffect(() => {
    router.replace(href);
  }, [href, router]);
  return <Navbar />;
}

export function SubscriptionGate({ children }: { children: ReactNode }) {
  const { copy } = useUiCopy();
  const pathname = usePathname();
  const params = useSearchParams();
  const videoHandoff = pathname === "/schedule" && !!params.get("fromVideo");
  const { current, requested, pending } = useWorkspaceIndex();
  const { hasFeature, isPending: featuresPending } = useFeatures();
  const videoRequested = !requested && pathname === "/schedule" && params.get("createVideo") === "1";
  const startVideo = videoRequested && hasFeature("VIDEO_EDITOR");
  const teamRoute =
    current &&
    (pathname === "/" ||
      pathname === "/schedule" ||
      pathname === "/media" ||
      pathname === "/analytics" ||
      pathname === "/inbox" ||
      pathname === "/accounts" ||
      /^\/posts\/[^/]+(?:\/edit)?$/.test(pathname));
  // Shared with the trial banner and compose-form allowance, so
  // the whole app reads one cached copy of the billing status per page load.
  const { data: billing, error, isPending } = useBillingStatus();

  const { data: session } = useSession();
  useEffect(() => {
    if (!billing || billing.selfHosted || !session) return;
    trackOnce(`authenticated:${session.session.id}:${billing.accessType}`, "Authenticated Visit", {
      access_type: billing.accessType || "inactive",
      plan: billing.plan?.key || "none",
      subscription_status: billing.subscription?.status || "none",
    });
  }, [billing, session]);

  const selfHosted = billing?.selfHosted === true;

  if (teamRoute || videoHandoff || startVideo || UNGATED_PATHS.has(pathname)) {
    return <SelfHostedContext.Provider value={selfHosted}>{children}</SelfHostedContext.Provider>;
  }

  if (isPending || (requested && pending) || (videoRequested && featuresPending)) {
    const returningFrom = connectionReturnPlatform(pathname, params);
    if (returningFrom) return <ConnectionReturn platform={returningFrom} stage="connecting" />;
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-muted-foreground">{copy("Loading...")}</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen bg-background">
        <Navbar />
        <main className="mx-auto flex min-h-[calc(100vh-3.5rem)] max-w-xl flex-col items-center justify-center px-6 text-center">
          <div className="rounded-2xl border border-border bg-card p-6">
            <h1 className="text-lg font-semibold tracking-[-0.025em]">{copy("Billing status unavailable")}</h1>
            <p className="mt-2 text-sm leading-6 text-muted-foreground">{error.message}</p>
            <Button type="button" onClick={() => window.location.reload()} className="mt-5">
              {copy("Retry")}{" "}
            </Button>
          </div>
        </main>
      </div>
    );
  }

  if (isExpiredTrialReadOnly(billing)) {
    const savedPost = /^(\/posts\/[^/]+)\/(?:edit|duplicate)(?:\/|$)/.exec(pathname);
    if (savedPost) return <ReadOnlyRedirect href={savedPost[1]} />;
    if (/^\/schedule(?:\/|$)/.test(pathname)) return <ReadOnlyRedirect href="/" />;
    if (pathname.startsWith("/accounts/connect/")) return <ReadOnlyRedirect href="/accounts" />;
    return <SelfHostedContext.Provider value={selfHosted}>{children}</SelfHostedContext.Provider>;
  }

  if (!billing?.active && billing?.trial) {
    return <TrialExpiredDialog displayCurrency={billing.displayCurrency} />;
  }

  // No trial and no plan: a lapsed paid subscription, or a user whose trial was
  // never created. The full pricing page is the only sensible destination.
  if (!billing?.active) {
    return (
      <div className="min-h-screen bg-background">
        <Navbar />
        <PlanSelection displayCurrency={billing?.displayCurrency} />
      </div>
    );
  }

  return <SelfHostedContext.Provider value={selfHosted}>{children}</SelfHostedContext.Provider>;
}
