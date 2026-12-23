import type { AccountResultsMap } from "@/types";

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
