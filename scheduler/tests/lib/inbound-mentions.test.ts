import { getUserFeatures } from "@/lib/features";
import { allowedPlatforms } from "@/lib/inbound-mentions";
jest.mock("@/lib/features", () => ({ getUserFeatures: jest.fn() }));
it("requires the same platform grant for owner and actor and normalizes legacy Twitter", async () => {
  jest
    .mocked(getUserFeatures)
    .mockImplementation(async (id) =>
      id === "owner"
        ? ["INBOUND_MENTIONS_X", "INBOUND_MENTIONS_INSTAGRAM"]
        : id === "actor"
          ? ["INBOUND_MENTIONS_X"]
          : [],
    );
  expect(await allowedPlatforms("owner", "actor")).toEqual(["x", "twitter"]);
  expect(await allowedPlatforms("owner", "stranger")).toEqual([]);
  expect(await allowedPlatforms("owner")).toContain("instagram");
});
