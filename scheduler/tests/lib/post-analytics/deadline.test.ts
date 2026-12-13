import { DeadlineExceededError, deadlineSignal } from "@/lib/post-analytics/deadline";

describe("deadlineSignal", () => {
  it("is already aborted when the deadline has passed", () => {
    for (const deadline of [Date.now(), Date.now() - 1000]) {
      const signal = deadlineSignal(deadline);
      // Synchronously: a zero timeout would only fire on a later tick.
      expect(signal?.aborted).toBe(true);
      expect(signal?.reason).toBeInstanceOf(DeadlineExceededError);
    }
  });

  it("fires at a future deadline and is absent without one", async () => {
    const signal = deadlineSignal(Date.now() + 20);
    expect(signal?.aborted).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(signal?.aborted).toBe(true);
    expect(deadlineSignal(undefined)).toBeUndefined();
  });
});
