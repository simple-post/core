import type { AccountOptionsMap } from "@/types";

// Existing API-created drafts can still carry a Facebook-native schedule.
// A web submission always uses the time selected in the composer.
export function webAccountOptions(
  options: AccountOptionsMap | undefined,
  accounts: readonly { id: string; platform: string }[],
) {
  const result = { ...options };
  for (const { id, platform } of accounts) {
    if (platform !== "facebook") continue;
    const next = { ...result[id] };
    delete next.publishAt;
    result[id] = next;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}
