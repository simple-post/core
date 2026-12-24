import { getUserFeatures, hasFeature } from "@/lib/features";
import { allowedPlatforms, assertMentionAccess } from "@/lib/outbound-mentions";
jest.mock("@/lib/features", () => ({ getUserFeatures: jest.fn(), hasFeature: jest.fn() }));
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

it("enables LinkedIn separately without requiring a company Page grant", async () => {
  jest.mocked(getUserFeatures).mockResolvedValue(["OUTBOUND_MENTIONS_LINKEDIN"]);
  expect(await allowedPlatforms("owner")).toEqual(["linkedin"]);
});

describe("assertMentionAccess", () => {
  const accounts = [
    { id: "ig", platform: "instagram" },
    { id: "fb", platform: "facebook" },
  ];
  const basic = { ig: { collaborators: ["friend"], userTags: [{ username: "friend" }] } };
  const check = (options: object) => assertMentionAccess("owner", accounts, options as never);
  const grant = (bigBang: boolean, ...features: string[]) => {
    jest.mocked(getUserFeatures).mockResolvedValue(features as never);
    jest.mocked(hasFeature).mockResolvedValue(bigBang);
  };

  it("keeps Instagram tags and collaborators included in BIGBANG", async () => {
    grant(true);
    await expect(check(basic)).resolves.toBeUndefined();
    grant(false);
    await expect(check(basic)).rejects.toMatchObject({ statusCode: 403 });
    grant(false, "OUTBOUND_MENTIONS_INSTAGRAM");
    await expect(check(basic)).resolves.toBeUndefined();
  });

  it("requires the platform grant for the new mentions, even with BIGBANG", async () => {
    grant(true);
    await expect(check({ ig: { instagramTags: [{ mediaIndex: 0, username: "friend" }] } })).rejects.toMatchObject({
      statusCode: 403,
    });
    await expect(check({ ...basic, fb: { facebookMentions: [{ name: "A", pageId: "1" }] } })).rejects.toMatchObject({
      statusCode: 403,
    });
    await expect(check({ ig: { instagramTags: [] }, fb: { facebookMentions: [] } })).resolves.toBeUndefined();
  });
});
