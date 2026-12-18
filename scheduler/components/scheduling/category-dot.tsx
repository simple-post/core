import { categoryColorHex } from "@/lib/categories/colors";
import { cn } from "@/lib/utils";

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
