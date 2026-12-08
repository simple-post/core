jest.mock("@/lib/prisma", () => ({ prisma: { $queryRaw: jest.fn() } }));
jest.mock("@/lib/logger/telegram", () => ({ sendTelegramOperatorAlert: jest.fn(async () => true) }));
import { checkXCostAlert, evaluateXCost, formatXCostAlert } from "@/lib/analytics/x-cost";
import { sendTelegramOperatorAlert } from "@/lib/logger/telegram";
import { prisma } from "@/lib/prisma";

beforeEach(() => jest.clearAllMocks());

it("flags a paid plan whose X cost reaches 30% of its net revenue", () => {
  const result = evaluateXCost([
    { plan: "basic", xCostUsd: 2.7, netRevenueMinor: 900, internalXCostUsd: 0 },
    { plan: "pro", xCostUsd: 1, netRevenueMinor: 2900, internalXCostUsd: 0 },
  ]);
  expect(result.plans.map((plan) => [plan.plan, plan.breached])).toEqual([
    ["basic", true],
    ["pro", false],
  ]);
  expect(result.total.share).toBeCloseTo(3.7 / 38);
  expect(result.breached).toBe(true);
});

it("judges trial cost only in the total and keeps internal cost out of the share", () => {
  const result = evaluateXCost([
    { plan: "basic", xCostUsd: 1, netRevenueMinor: 900, internalXCostUsd: 50 },
    { plan: "trial", xCostUsd: 2, netRevenueMinor: 0, internalXCostUsd: 0 },
  ]);
  expect(result.plans.find((plan) => plan.plan === "trial")).toMatchObject({ breached: false });
  expect(result.total).toMatchObject({ xCostUsd: 3, internalXCostUsd: 50, breached: true });
});

it("alerts only when the threshold is reached", async () => {
  jest
    .mocked(prisma.$queryRaw)
    .mockResolvedValueOnce([{ plan: "basic", x_cost_usd: 1, internal_x_cost_usd: 0, net_revenue_minor: 900 }]);
  await expect(checkXCostAlert(new Date("2026-12-31T00:00:00Z"))).resolves.toMatchObject({ breached: false });
  expect(sendTelegramOperatorAlert).not.toHaveBeenCalled();

  jest
    .mocked(prisma.$queryRaw)
    .mockResolvedValueOnce([{ plan: "basic", x_cost_usd: 4, internal_x_cost_usd: 0.5, net_revenue_minor: 900 }]);
  await expect(checkXCostAlert(new Date("2026-12-31T00:00:00Z"))).resolves.toMatchObject({
    breached: true,
    alerted: true,
  });
  const text = jest.mocked(sendTelegramOperatorAlert).mock.calls[0][0];
  expect(text).toContain("SimplePost X cost alert");
  expect(text).not.toContain("pause");
  expect(text).toContain("basic (over)");
  expect(text).toContain("Internal accounts, not in the share: $0.50");
});

it("formats plans without revenue", () => {
  const text = formatXCostAlert(
    evaluateXCost([{ plan: "trial", xCostUsd: 1, netRevenueMinor: 0, internalXCostUsd: 0 }]),
    new Date("2026-12-31T00:00:00Z"),
    30,
  );
  expect(text).toContain("trial: $1.00 vs 0.00 (no revenue)");
});
