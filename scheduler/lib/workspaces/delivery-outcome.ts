import type { AccountResultsMap } from "@/types";

import type { Snapshot } from "./contracts";

/**
 * True when a failed delivery certainly reached no platform. Only then can its
 * post be edited, moved back to draft or deleted without losing track of
 * something that is already public.
 */
export function reachedNoPlatform(accountResults: unknown, checkpoints: { state: string }[]): boolean {
  const results = Object.values((accountResults as AccountResultsMap | null) ?? {});
  return (
    checkpoints.every((checkpoint) => checkpoint.state === "failed") &&
    results.every(
      (result) =>
        !result.success &&
        result.error !== "PUBLISH_OUTCOME_UNKNOWN" &&
        !result.placementResults?.some((placement) => placement.success),
    )
  );
}

/**
 * Approved destinations a failed delivery could not reach because their account
 * is gone. Disconnecting removes the account from the delivery, so only the
 * approved version still names it.
 */
export function disconnectedDestinations(snapshot: unknown, linked: { id: string }[], accountResults: unknown) {
  const variants = (snapshot as Partial<Snapshot> | null)?.variants ?? [];
  return variants.flatMap(({ accountId, platform, destination }) => {
    if (!accountId || linked.some((account) => account.id === accountId)) return [];
    const result = (accountResults as AccountResultsMap | null)?.[accountId];
    if (result?.success) return [];
    // An attempt before the disconnect keeps its own outcome.
    const attempted = !!result && result.error !== "ACCOUNT_NOT_FOUND";
    return [
      {
        id: accountId,
        platform,
        displayName: destination?.label ?? null,
        username: null,
        success: false,
        message: result?.message,
        unknown: result?.error === "PUBLISH_OUTCOME_UNKNOWN",
        disconnected: !attempted,
      },
    ];
  });
}
