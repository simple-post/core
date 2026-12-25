"use client";
import { pricingEnabled, INTERVALS, type Interval } from "@/lib/billing/plans";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
export function IntervalChoice({ value, onChange }: { value: Interval; onChange: (i: Interval) => void }) {
  const { copy } = useUiCopy();
  if (!pricingEnabled()) return null;
  return (
    <div className="mb-8 flex flex-wrap justify-center gap-2">
      {INTERVALS.map((i) => (
        <button
          key={i}
          type="button"
          aria-pressed={i === value}
          className="rounded-full border px-4 py-2 text-sm aria-pressed:bg-primary aria-pressed:text-primary-foreground"
          onClick={() => onChange(i)}>
          {i === "monthly" ? copy("Monthly") : copy("Yearly · 2 months free")}
        </button>
      ))}
    </div>
  );
}
