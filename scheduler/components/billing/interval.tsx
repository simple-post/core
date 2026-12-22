"use client";
import { allowances, pricingEnabled, INTERVALS, type Interval, type BillingPlan } from "@/lib/billing/plans";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
export function IntervalChoice({ value, onChange }: { value: Interval; onChange: (i: Interval) => void }) {
  const { copy } = useUiCopy();
  if (!pricingEnabled()) return null;
  return (
    <div className="my-4 flex flex-wrap justify-center gap-2">
      {INTERVALS.map((i) => (
        <button
          key={i}
          type="button"
          aria-pressed={i === value}
          className="rounded-full border px-4 py-2 text-sm aria-pressed:bg-foreground aria-pressed:text-background"
          onClick={() => onChange(i)}>
          {i === "monthly" ? copy("Monthly") : copy("Yearly · 2 months free")}
        </button>
      ))}
    </div>
  );
}
export function Included({ plan }: { plan: BillingPlan }) {
  const { copy } = useUiCopy();
  if (!pricingEnabled()) return null;
  const { seats, workspaces, storageGB, analyses, minutes } = allowances[plan.key];
  return (
    <ul className="mb-4 space-y-1 text-sm text-muted-foreground">
      <li>{copy("Seats {{seats}} · Shared workspaces {{workspaces}}", { seats, workspaces })}</li>
      <li>{copy("{{storageGB}} GB Media", { storageGB })}</li>
      <li>
        {copy("{{analyses, number}} analyses and {{minutes}} voiceover minutes per month", { analyses, minutes })}
      </li>
      <li>{plan.limits.apiAccess ? copy("CLI, MCP and API keys") : copy("CLI and MCP")}</li>
    </ul>
  );
}
