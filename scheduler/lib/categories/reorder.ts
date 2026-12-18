// Browser-safe helper for the categories settings: moving a category up or
// down and deriving the position updates that persist the new order.

export interface OrderedCategory {
  id: string;
  position: number;
}

/** Categories in display order (position, then stable by input order). */
export function sortCategories<T extends OrderedCategory>(categories: T[]): T[] {
  return categories
    .map((category, index) => ({ category, index }))
    .sort((a, b) => a.category.position - b.category.position || a.index - b.index)
    .map(({ category }) => category);
}

/**
 * Position updates needed to move a category one step. Positions are
 * renumbered 0..n-1 and only categories whose position changes are returned.
 */
export function movePositions(
  categories: OrderedCategory[],
  id: string,
  direction: "up" | "down",
): Array<{ id: string; position: number }> {
  const ordered = sortCategories(categories);
  const from = ordered.findIndex((category) => category.id === id);
  const to = direction === "up" ? from - 1 : from + 1;
  if (from === -1 || to < 0 || to >= ordered.length) return [];
  const next = [...ordered];
  [next[from], next[to]] = [next[to], next[from]];
  return next.flatMap((category, position) => (category.position === position ? [] : [{ id: category.id, position }]));
}
