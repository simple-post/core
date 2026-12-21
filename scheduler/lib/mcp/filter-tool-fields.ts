// Keep structured tool results consistent with the fields advertised in the output schema.
export function filterToolFields(value: object, hidden: ReadonlySet<string>): Record<string, unknown> {
  function visit(item: unknown): unknown {
    if (Array.isArray(item)) return item.map((child) => visit(child));
    if (
      item &&
      typeof item === "object" &&
      (Object.getPrototypeOf(item) === Object.prototype || Object.getPrototypeOf(item) === null)
    )
      return filterToolFields(item as Record<string, unknown>, hidden);
    return item;
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !hidden.has(key))
      .map(([key, item]) => [key, visit(item)]),
  );
}
