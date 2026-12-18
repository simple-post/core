import { Feature } from "@prisma/client";

import { hasFeature } from "@/lib/features";
import { isBigBangEnabled, requireBigBangScheduling } from "@/lib/scheduling/access";

jest.mock("@/lib/features", () => ({ hasFeature: jest.fn() }));

beforeEach(() => jest.resetAllMocks());

it("checks the BIGBANG grant for the user", async () => {
  jest.mocked(hasFeature).mockResolvedValue(true);
  expect(await isBigBangEnabled("u1")).toBe(true);
  expect(hasFeature).toHaveBeenCalledWith("u1", Feature.BIGBANG);
  await expect(requireBigBangScheduling("u1")).resolves.toBeUndefined();
});

it("throws a 403 without the grant", async () => {
  jest.mocked(hasFeature).mockResolvedValue(false);
  expect(await isBigBangEnabled("u1")).toBe(false);
  await expect(requireBigBangScheduling("u1")).rejects.toMatchObject({
    statusCode: 403,
    message: "Advanced scheduling is not enabled for this account.",
  });
});
