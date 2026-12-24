import { getUserFeatures } from "@/lib/features";
import { allowedPlatforms } from "@/lib/import-external";
jest.mock("@/lib/features", () => ({ getUserFeatures: jest.fn() }));
it("requires the same platform grant for owner and actor and normalizes legacy Twitter", async () => {
  jest
    .mocked(getUserFeatures)
    .mockImplementation(async (id) =>
      id === "owner" ? ["IMPORT_EXTERNAL_X", "IMPORT_EXTERNAL_INSTAGRAM"] : id === "actor" ? ["IMPORT_EXTERNAL_X"] : [],
    );
  expect(await allowedPlatforms("owner", "actor")).toEqual(["x", "twitter"]);
  expect(await allowedPlatforms("owner", "stranger")).toEqual([]);
  expect(await allowedPlatforms("owner")).toContain("instagram");
});
