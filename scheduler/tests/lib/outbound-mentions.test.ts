import { getUserFeatures } from "@/lib/features";
import { allowedPlatforms } from "@/lib/outbound-mentions";
jest.mock("@/lib/features", () => ({ getUserFeatures: jest.fn() }));
it("requires the same platform grant for owner and actor and normalizes legacy Twitter", async () => {
  jest
    .mocked(getUserFeatures)
    .mockImplementation(async (id) =>
      id === "owner"
        ? ["OUTBOUND_MENTIONS_X", "OUTBOUND_MENTIONS_INSTAGRAM"]
        : id === "actor"
          ? ["OUTBOUND_MENTIONS_X"]
          : [],
    );
  expect(await allowedPlatforms("owner", "actor")).toEqual(["x", "twitter"]);
  expect(await allowedPlatforms("owner", "stranger")).toEqual([]);
  expect(await allowedPlatforms("owner")).toContain("instagram");
});
