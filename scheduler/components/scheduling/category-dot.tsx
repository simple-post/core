import type { CategoryColor } from "@/lib/categories/constants";
import { cn } from "@/lib/utils";

const CATEGORY_COLOR_HEX: Record<CategoryColor, string> = {
  slate: "#64748b",
  red: "#ef4444",
  orange: "#f97316",
  amber: "#f59e0b",
  green: "#22c55e",
  teal: "#14b8a6",
  blue: "#3b82f6",
  indigo: "#6366f1",
  violet: "#8b5cf6",
  pink: "#ec4899",
};

export function categoryColorHex(color: string): string {
  return CATEGORY_COLOR_HEX[color as CategoryColor] ?? CATEGORY_COLOR_HEX.slate;
}

/** Small round swatch in a category's colour. */
export function CategoryDot({ color, className }: { color: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("inline-block size-2.5 shrink-0 rounded-full", className)}
      style={{ backgroundColor: categoryColorHex(color) }}
    />
  );
}

/** Colour dot plus name, for post detail pages and lists. */
export function CategoryBadge({
  category,
  className,
}: {
  category: { name: string; color: string };
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-0.5 text-xs font-medium text-foreground",
        className,
      )}>
      <CategoryDot color={category.color} />
      <span className="truncate">{category.name}</span>
    </span>
  );
}
