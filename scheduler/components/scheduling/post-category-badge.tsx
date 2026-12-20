import { CategoryDot } from "@/components/scheduling/category-dot";
import { Badge } from "@/components/ui/badge";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { cn } from "@/lib/utils";

/** Smaller category dot for chips and calendar entries; same colours as `CategoryDot`. */
export function CategoryColorDot({ color, className }: { color?: string | null; className?: string }) {
  return <CategoryDot color={color ?? ""} className={cn("size-2", className)} />;
}

/** Colour dot and name of a post's category, for post cards. */
export function PostCategoryBadge({
  category,
  className,
}: {
  category: { name: string; color: string; paused?: boolean } | null | undefined;
  className?: string;
}) {
  const { copy } = useUiCopy();
  if (!category) return null;
  return (
    <Badge variant="outline" className={cn("max-w-48 normal-case tracking-normal", className)} title={category.name}>
      <CategoryColorDot color={category.color} />
      <span className="truncate" dir="auto">
        {category.name}
        {category.paused && <strong className="text-amber-500"> · {copy("Paused")}</strong>}
      </span>
    </Badge>
  );
}
