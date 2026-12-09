export class DeadlineExceededError extends Error {
  constructor() {
    super("Analytics refresh deadline exceeded");
    this.name = "DeadlineExceededError";
  }
}

export function pastDeadline(deadline: number | undefined): boolean {
  return deadline !== undefined && Date.now() >= deadline;
}

/**
 * Settles with `work`, or rejects with DeadlineExceededError once `deadline`
 * passes. Provider SDK calls cannot be cancelled, so the work keeps running
 * in the background; callers make sure its late result is harmless (leases,
 * idempotent writes, a deadline check before every provider call).
 */
export async function beforeDeadline<T>(work: Promise<T>, deadline: number | undefined): Promise<T> {
  if (deadline === undefined) return work;
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    work.catch(() => undefined);
    throw new DeadlineExceededError();
  }
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new DeadlineExceededError()), remaining);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    // The abandoned work may still fail later; never let that become an unhandled rejection.
    work.catch(() => undefined);
  }
}

/**
 * An AbortSignal that fires at `deadline`, for provider SDK calls (none without a deadline).
 * Already aborted when the deadline has passed: a zero timeout only fires on a later tick,
 * and fast work could start in between.
 */
export function deadlineSignal(deadline: number | undefined): AbortSignal | undefined {
  if (deadline === undefined) return undefined;
  const remaining = deadline - Date.now();
  return remaining <= 0 ? AbortSignal.abort(new DeadlineExceededError()) : AbortSignal.timeout(remaining);
}
