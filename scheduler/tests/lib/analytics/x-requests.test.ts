jest.mock("@/lib/analytics/events", () => ({ recordFunnelEvent: jest.fn() }));
import { recordFunnelEvent } from "@/lib/analytics/events";
import { estimatedXRequestCostUsd, meterXRequests } from "@/lib/analytics/x-requests";

it("records each answered X request with the plan at the time and internal accounts flagged", async () => {
  const options = meterXRequests({ x: {} }, "u");
  const meter = (options.x as { onApiRequest: (request: unknown) => Promise<void> }).onApiRequest;
  await meter({ endpoint: "analytics_read", outcome: "accepted", resources: 3 });
  expect(recordFunnelEvent).toHaveBeenCalledWith("u", "x_api_request", {
    channel: "api",
    internalAccounts: "flag",
    planAtTime: true,
    properties: { endpoint: "analytics_read", outcome: "accepted", resources: 3 },
  });
  expect(meterXRequests({}, "u")).toEqual({});
});

it("prices requests at X list prices", () => {
  expect(estimatedXRequestCostUsd({ endpoint: "post_create", hasUrl: true })).toBe(0.2);
  expect(estimatedXRequestCostUsd({ endpoint: "post_create", hasUrl: false })).toBe(0.015);
  expect(estimatedXRequestCostUsd({ endpoint: "repost" })).toBe(0.015);
  expect(estimatedXRequestCostUsd({ endpoint: "user_lookup" })).toBe(0.01);
  expect(estimatedXRequestCostUsd({ endpoint: "analytics_read", resources: 10 })).toBeCloseTo(0.05);
});
