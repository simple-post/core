"use client";

import { CategoryDot } from "@/components/scheduling/category-dot";
import { Label } from "@/components/ui/label";
import { UiCopy } from "@/components/ui-copy";
import { SectionLink as Link } from "@/components/visual/section-link";
import { workspaceHref } from "@/components/workspaces/workspace-href";
import { useCategories } from "@/hooks/use-scheduling";
import { sortCategories } from "@/lib/categories/reorder";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { cn } from "@/lib/utils";

const chipClass =
  "inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-full border px-3 py-1 text-sm outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-primary/30 disabled:opacity-50";

/**
 * Optional single category for a post, shown as a row of colored chips.
 * Rendered only for BIGBANG users (the caller decides).
 */
export function CategoryPicker({
  value,
  onChange,
  workspaceId = null,
  disabled,
}: {
  value: string | null;
  onChange: (categoryId: string | null) => void;
  workspaceId?: string | null;
  disabled?: boolean;
}) {
  const { copy } = useUiCopy();
  const { data, isLoading } = useCategories(workspaceId);
  const categories = sortCategories(data ?? []);

  if (isLoading) return null;
  if (categories.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        <UiCopy
          source="<part1>Add categories in Settings</part1> to group posts and give them their own posting slots."
          components={{
            part1: (
              <Link
                href={workspaceHref("/workspaces/settings", workspaceId) + "#categories"}
                className="underline underline-offset-2 hover:text-foreground"
              />
            ),
          }}
        />
      </p>
    );
  }

  return (
    <div className="space-y-2">
      <Label id="post-category-label" className="text-sm font-medium">
        {copy("Category")}
      </Label>
      <div role="radiogroup" aria-labelledby="post-category-label" className="flex flex-wrap gap-2">
        <button
          type="button"
          role="radio"
          aria-checked={value === null}
          disabled={disabled}
          onClick={() => onChange(null)}
          className={cn(
            chipClass,
            value === null
              ? "border-primary/40 bg-primary/10 font-medium text-primary"
              : "border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground",
          )}>
          {copy("No category")}
        </button>
        {categories.map((category) => {
          const selected = category.id === value;
          return (
            <button
              key={category.id}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={disabled}
              onClick={() => onChange(category.id)}
              className={cn(
                chipClass,
                selected
                  ? "border-primary/40 bg-primary/10 font-medium text-foreground"
                  : "border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground",
              )}>
              <CategoryDot color={category.color} />
              <span className="truncate">{category.name}</span>
              {category.paused && <strong className="text-amber-500">{copy("Paused")}</strong>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
