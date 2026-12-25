import { engagementPlatforms } from "@/lib/engagement";
import { hasFeature } from "@/lib/features";
import { assertMentionAccess } from "@/lib/outbound-mentions";

jest.mock("@/lib/engagement", () => ({ engagementPlatforms: jest.fn() }));
jest.mock("@/lib/features", () => ({ hasFeature: jest.fn() }));

describe("assertMentionAccess", () => {
  const accounts = [
    { id: "ig", platform: "instagram" },
    { id: "fb", platform: "facebook" },
  ];
  const basic = { ig: { collaborators: ["friend"], userTags: [{ username: "friend" }] } };
  const check = (options: object) => assertMentionAccess("owner", accounts, options as never);
  const grant = (bigBang: boolean, ...platforms: string[]) => {
    jest.mocked(engagementPlatforms).mockResolvedValue(platforms);
    jest.mocked(hasFeature).mockResolvedValue(bigBang);
  };

  it("keeps Instagram tags and collaborators included in BIGBANG", async () => {
    grant(true);
    await expect(check(basic)).resolves.toBeUndefined();
    grant(false);
    await expect(check(basic)).rejects.toMatchObject({ statusCode: 403 });
    grant(false, "instagram");
    await expect(check(basic)).resolves.toBeUndefined();
  });

  it("treats the new mentions as unknown options without the platform grant, even with BIGBANG", async () => {
    grant(true);
    await expect(check({ ig: { instagramTags: [{ mediaIndex: 0, username: "friend" }] } })).rejects.toMatchObject({
      statusCode: 400,
      message: "Unknown account option: instagramTags",
    });
    await expect(check({ ...basic, fb: { facebookMentions: [{ name: "A", pageId: "1" }] } })).rejects.toMatchObject({
      statusCode: 400,
    });
    await expect(check({ ig: { instagramTags: [] }, fb: { facebookMentions: [] } })).resolves.toBeUndefined();
  });
});
