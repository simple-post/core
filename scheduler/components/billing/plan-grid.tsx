"use client";

import type { CSSProperties, ReactNode } from "react";

import { Check } from "lucide-react";

import { UiCopy } from "@/components/ui-copy";
import type { BillingDisplayCurrency } from "@/lib/billing/display-currency";
import {
  allowances,
  BILLING_PLANS,
  getBillingPlanPrice,
  pricingEnabled,
  type BillingPlan,
  type Interval,
} from "@/lib/billing/plans";
import { docsUrl } from "@/lib/docs";
import { accountLimit, planDescription, planName, postLimit } from "@/lib/i18n/billing-display";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { cn } from "@/lib/utils";

/** Rules between columns, and space between rows where the columns wrap. */
const COLUMN =
  "grid min-w-0 grid-rows-subgrid gap-y-0 border-border " +
  "max-sm:not-first:mt-8 max-sm:not-first:border-t max-sm:not-first:pt-8 " +
  "sm:max-lg:odd:pe-6 sm:max-lg:even:border-s sm:max-lg:even:ps-6 sm:max-lg:nth-[n+3]:mt-10 " +
  "lg:px-4 lg:not-first:border-s lg:first:ps-0 lg:last:pe-0 xl:px-6";

/** The plan columns from the landing page, so prices and limits read the same in both places. */
export function PlanGrid({
  interval,
  displayCurrency,
  badge,
  action,
}: {
  interval: Interval;
  displayCurrency: BillingDisplayCurrency;
  badge?: (plan: BillingPlan) => ReactNode;
  action: (plan: BillingPlan) => ReactNode;
}) {
  const { copy, locale } = useUiCopy();
  const format = new Intl.NumberFormat(locale);
  const tiers = pricingEnabled();

  function limits(plan: BillingPlan): [string, string][] {
    const volume: [string, string][] = [
      [copy("Social accounts"), accountLimit(plan, locale, copy)],
      [copy("Posts per month"), postLimit(plan, locale, copy)],
    ];
    if (!tiers) return volume;
    const { seats, workspaces, storageGB, analyses, minutes } = allowances[plan.key];
    return [
      [copy("People"), seats === 1 ? copy("Just you") : format.format(seats)],
      [copy("Team workspaces"), workspaces ? format.format(workspaces) : copy("Personal only")],
      ...volume,
      [copy("Media storage"), copy("{{gb, number}} GB", { gb: storageGB })],
      [copy("AI analyses / month"), format.format(analyses)],
      [copy("Voiceover min / month"), format.format(minutes)],
    ];
  }

  return (
    <div className={cn("grid sm:grid-cols-2", tiers ? "lg:grid-cols-4" : "lg:grid-cols-3")}>
      {BILLING_PLANS.map((plan) => {
        const rows = limits(plan);
        // Name, audience, price and action, plus the access line on the current plans.
        const span: CSSProperties = { gridRow: `span ${rows.length + (tiers ? 5 : 4)}` };
        return (
          <article key={plan.key} aria-labelledby={`plan-${plan.key}`} className={COLUMN} style={span}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h2
                id={`plan-${plan.key}`}
                className="text-2xl leading-tight font-semibold tracking-[-0.035em] text-foreground">
                {planName(plan.name, copy)}
              </h2>
              {badge?.(plan)}
            </div>
            <p className="mt-2 text-sm leading-5 text-pretty text-muted-foreground">
              {planDescription(plan.description, copy)}
            </p>
            <p className="my-5 whitespace-nowrap">
              <span className="text-[2.75rem] leading-none font-semibold tracking-[-0.05em] text-primary">
                {getBillingPlanPrice(plan, displayCurrency, interval)}
              </span>
              <span className="ms-1.5 text-sm text-muted-foreground">
                {interval === "yearly" ? copy("/ year") : copy("/ month")}
              </span>
            </p>
            <dl className="grid grid-rows-subgrid" style={{ gridRow: `span ${rows.length}` }}>
              {rows.map(([label, amount]) => (
                <div
                  key={label}
                  className="flex items-center justify-between gap-2 border-t border-border py-2 text-sm">
                  <dt className="leading-5 text-muted-foreground">{label}</dt>
                  <dd className="max-w-[48%] shrink-0 text-end font-semibold text-foreground tabular-nums">{amount}</dd>
                </div>
              ))}
            </dl>
            {tiers && (
              <p className="mt-3.5 flex items-start gap-2 text-sm leading-5 text-foreground">
                <Check className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
                {plan.limits.apiAccess ? copy("Client approvals and API access") : copy("Read-only preview links")}
              </p>
            )}
            <div className="mt-5 grid">{action(plan)}</div>
          </article>
        );
      })}
    </div>
  );
}

/** Button look shared by every plan column. It stays quiet until hovered, as on the landing page. */
export const PLAN_ACTION =
  "h-auto min-h-11 gap-2 px-2 whitespace-normal hover:border-primary hover:bg-primary hover:text-primary-foreground";

/** What no plan leaves out, so the columns only list differences. */
export function EveryPlanIncludes() {
  const { copy } = useUiCopy();
  if (!pricingEnabled()) return null;
  const link = "underline underline-offset-4 hover:text-primary";
  return (
    <div className="mb-6 grid gap-x-6 gap-y-2 rounded-lg bg-secondary px-5 py-4 text-sm leading-6 md:grid-cols-[auto_1.3fr_1fr]">
      <strong className="font-semibold text-primary">{copy("Every plan includes")}</strong>
      <p>
        {copy("Publishing to 10 networks, a media library, post series, photo-to-video conversion and scheduling.")}
      </p>
      <p>
        <UiCopy
          source="Use the <part1>web app</part1>, ChatGPT, Claude, <part2>other MCP clients</part2> or the <part3>CLI</part3>."
          components={{
            part1: <span />,
            part2: <a href={docsUrl("/mcp")} target="_blank" rel="noopener noreferrer" className={link} />,
            part3: <a href={docsUrl("/cli")} target="_blank" rel="noopener noreferrer" className={link} />,
          }}
        />
      </p>
    </div>
  );
}
