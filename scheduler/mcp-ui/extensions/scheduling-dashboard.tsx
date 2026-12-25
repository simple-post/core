import { useEffect } from "react";

import { CategoryFilterChips } from "@/components/scheduling/category-filter-chips";
import { useCategories } from "@/hooks/use-scheduling";
import { resolveCategoryFilter } from "@/lib/category-filter";

/** Category filter of the personal dashboard, as on the web. Rendered only with BIGBANG. */
export function PersonalCategoryFilter({
  value,
  onChange,
}: {
  value: string | null;
  onChange: (value: string | null) => void;
}) {
  const { data } = useCategories(null);
  const filter = resolveCategoryFilter(value, data);
  const deleted = Boolean(value) && filter === null;
  useEffect(() => {
    if (deleted) onChange(null);
    // Only a category disappearing resets the filter, not a new callback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deleted]);
  return data?.length ? <CategoryFilterChips categories={data} value={filter} onChange={onChange} /> : null;
}
