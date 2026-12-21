// URL handling for the dashboard category filter (BIGBANG): `?category=<id>|none`.

export const UNCATEGORIZED_FILTER = "none";
const MAX_FILTER_LENGTH = 100;

/** Raw `?category=` value to a usable filter, or null for "All". */
export function parseCategoryFilter(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed || trimmed.length > MAX_FILTER_LENGTH) return null;
  return trimmed;
}

/**
 * The filter to apply. Null when the feature is off. While the category list
 * is still loading the URL value is trusted; once loaded, an unknown id (for
 * example a deleted category) falls back to "All".
 */
export function resolveCategoryFilter(
  value: string | null | undefined,
  categories: readonly { id: string }[] | undefined,
): string | null {
  const filter = parseCategoryFilter(value);
  if (!filter || filter === UNCATEGORIZED_FILTER || !categories) return filter;
  return categories.some((category) => category.id === filter) ? filter : null;
}

/** Dashboard URL with `tab` and/or `category` changed and every other param kept. */
export function buildDashboardHref(
  current: { toString(): string },
  changes: { tab?: string; category?: string | null },
): string {
  const params = new URLSearchParams(current.toString());
  if (changes.tab !== undefined) params.set("tab", changes.tab);
  if (changes.category !== undefined) {
    if (changes.category) params.set("category", changes.category);
    else params.delete("category");
  }
  const query = params.toString();
  return query ? `/?${query}` : "/";
}
