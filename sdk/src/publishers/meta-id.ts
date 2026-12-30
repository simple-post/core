/** Graph sometimes encodes 64-bit IDs as JSON numbers. A rounded ID can target another object. */
export function graphIdReviver(key: string, value: unknown, context?: { source?: string }) {
  if (key !== "id" || typeof value !== "number") return value;
  const digits = context?.source ?? (Number.isSafeInteger(value) ? String(value) : undefined);
  if (!digits || !/^\d+$/u.test(digits)) throw new Error("Invalid Graph object ID.");
  return digits;
}
