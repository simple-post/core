// Browser-safe colour palette of post categories: the single map every
// category dot, badge and colour picker reads.
import type { CategoryColor } from "@/lib/categories/constants";

export const CATEGORY_COLOR_HEX: Record<CategoryColor, string> = {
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

/** Hex colour of a category colour id; unknown or missing ids fall back to slate. */
export function categoryColorHex(color?: string | null): string {
  return CATEGORY_COLOR_HEX[(color ?? "") as CategoryColor] ?? CATEGORY_COLOR_HEX.slate;
}
