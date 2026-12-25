import { engagementPlatforms, hasEngagement, requireEngagement } from "@/lib/engagement";
import { prisma } from "@/lib/prisma";

jest.mock("@/lib/prisma", () => ({ prisma: { userFeature: { findUnique: jest.fn() } } }));

type Grant = { restrictPlatforms: boolean; platforms: string[] };
const everything: Grant = { restrictPlatforms: false, platforms: [] };
function grant(grants: Record<string, Grant>) {
  jest
    .mocked(prisma.userFeature.findUnique)
    .mockImplementation(
      ({ where }) =>
        Promise.resolve(
          where.userId_feature!.feature === "ENGAGEMENT_ADVANCED"
            ? (grants[where.userId_feature!.userId] ?? null)
            : null,
        ) as never,
    );
}

afterEach(() => {
  delete process.env.GLOBAL_FEATURES;
  delete process.env.PRICING_V2_ENABLED;
});

it.each(["false", "true"])("stays closed without a personal grant (pricing %s)", async (pricing) => {
  process.env.PRICING_V2_ENABLED = pricing;
  process.env.GLOBAL_FEATURES = "ENGAGEMENT_ADVANCED";
  grant({});
  expect(await engagementPlatforms("owner")).toEqual([]);
  expect(await hasEngagement("x", "owner")).toBe(false);
});

it("covers every platform by default and only the listed ones when limited", async () => {
  grant({ all: everything, some: { restrictPlatforms: true, platforms: ["x", "threads"] } });
  expect(await engagementPlatforms("all")).toEqual(expect.arrayContaining(["x", "twitter", "facebook", "forem"]));
  expect(await engagementPlatforms("some")).toEqual(["x", "twitter", "threads"]);
  expect(await hasEngagement("twitter", "some")).toBe(true);
  expect(await hasEngagement("facebook", "some")).toBe(false);
});

it("needs both the owner and the person acting", async () => {
  grant({ owner: everything, member: { restrictPlatforms: true, platforms: ["threads"] } });
  expect(await engagementPlatforms("owner", "member")).toEqual(["threads"]);
  expect(await engagementPlatforms("owner", "outsider")).toEqual([]);
  expect(await engagementPlatforms("outsider", "owner")).toEqual([]);
});

it("answers like a missing route without the grant", async () => {
  grant({ owner: everything });
  await expect(requireEngagement("owner", "outsider")).rejects.toMatchObject({
    statusCode: 404,
    message: "Resource not found",
  });
  await expect(requireEngagement("owner")).resolves.toContain("threads");
});
