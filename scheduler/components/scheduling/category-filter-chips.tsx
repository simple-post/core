"use client";

import { CategoryColorDot } from "@/components/scheduling/post-category-badge";
import type { PostCategorySummary } from "@/lib/categories/constants";
import { UNCATEGORIZED_FILTER } from "@/lib/category-filter";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { cn } from "@/lib/utils";

/**
 * Filter chips for the dashboard: All, each category and Uncategorized.
 * `value` is null for All, a category id, or "none".
 */
export function CategoryFilterChips({
  categories,
  value,
  onChange,
  className,
}: {
  categories: PostCategorySummary[];
  value: string | null;
  onChange: (value: string | null) => void;
  className?: string;
}) {
  const { copy } = useUiCopy();
  const chips: { id: string | null; label: string; color?: string }[] = [
    { id: null, label: copy("All") },
    ...categories.map((category) => ({
      id: category.id,
      label: category.paused ? category.name + " · " + copy("Paused") : category.name,
      color: category.color,
    })),
    { id: UNCATEGORIZED_FILTER, label: copy("Uncategorized") },
  ];

  return (
    <div
      role="group"
      aria-label={copy("Filter by category")}
      className={cn("simplepost-visual -mx-1 flex flex-wrap items-center gap-1.5 px-1", className)}>
      {chips.map((chip) => {
        const active = chip.id === value;
        return (
          <button
            key={chip.id ?? "all"}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(chip.id)}
            className={cn(
              "inline-flex h-8 max-w-56 items-center gap-1.5 rounded-full border px-3 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              active
                ? "border-primary/40 bg-primary/10 text-foreground"
                : "border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground",
            )}>
            {chip.color ? <CategoryColorDot color={chip.color} /> : null}
            <span className="truncate" dir="auto">
              {chip.label}
            </span>
          </button>
        );
      })}
    </div>
  );
}
