import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

// Static class names so Tailwind can see them. Keys mirror CATEGORY_COLORS.
const DOT_CLASSES: Record<string, string> = {
  slate: "bg-slate-500",
  red: "bg-red-500",
  orange: "bg-orange-500",
  amber: "bg-amber-500",
  green: "bg-green-500",
  teal: "bg-teal-500",
  blue: "bg-blue-500",
  indigo: "bg-indigo-500",
  violet: "bg-violet-500",
  pink: "bg-pink-500",
};

export function CategoryColorDot({ color, className }: { color?: string | null; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-block size-2 shrink-0 rounded-full",
        DOT_CLASSES[color ?? ""] ?? DOT_CLASSES.slate,
        className,
      )}
    />
  );
}

/** Colour dot and name of a post's category, for post cards. */
export function PostCategoryBadge({
  category,
  className,
}: {
  category: { name: string; color: string } | null | undefined;
  className?: string;
}) {
  if (!category) return null;
  return (
    <Badge variant="outline" className={cn("max-w-48 normal-case tracking-normal", className)} title={category.name}>
      <CategoryColorDot color={category.color} />
      <span className="truncate" dir="auto">
        {category.name}
      </span>
    </Badge>
  );
}
