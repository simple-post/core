import { NextRequest } from "next/server";

import { POST } from "@/app/api/internal/x-cost/check/route";
import { checkXCostAlert } from "@/lib/analytics/x-cost";
jest.mock("@/lib/analytics/x-cost", () => ({ checkXCostAlert: jest.fn() }));
const request = (token = "Bearer test-dispatch-secret") =>
  new NextRequest("http://localhost/api/internal/x-cost/check", { method: "POST", headers: { authorization: token } });
beforeEach(() => jest.clearAllMocks());
it.each(["", "Bearer wrong", "Basic test-dispatch-secret"])("rejects unauthorized checks: %s", async (token) => {
  const response = await POST(request(token));
  expect(response.status).toBe(401);
  expect(checkXCostAlert).not.toHaveBeenCalled();
});
it("returns aggregates only and hides failures", async () => {
  jest.mocked(checkXCostAlert).mockResolvedValue({
    breached: false,
    alerted: false,
    windowDays: 30,
    end: "2026-12-31T00:00:00.000Z",
    total: { plan: "all", xCostUsd: 1, netRevenueMinor: 900, internalXCostUsd: 0, share: 0.11, breached: false },
    plans: [],
  });
  const response = await POST(request());
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ breached: false, windowDays: 30 });
  jest.mocked(checkXCostAlert).mockRejectedValue(new Error("private database details"));
  const failed = await POST(request());
  expect(failed.status).toBe(503);
  expect(await failed.json()).toEqual({ error: "X cost check failed" });
});
