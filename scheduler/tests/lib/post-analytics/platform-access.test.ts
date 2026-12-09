import { Feature } from "@prisma/client";

import { hasPlatformFeature, scopedFeaturePlatforms } from "@/lib/feature-platforms";
import { hasFeature } from "@/lib/features";
import { analyticsPlatforms } from "@/lib/post-analytics/platform-access";
import { prisma } from "@/lib/prisma";

jest.mock("@/lib/features", () => ({ hasFeature: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ prisma: { userFeature: { findUnique: jest.fn() } } }));

beforeEach(() => {
  jest.mocked(hasFeature).mockResolvedValue(true);
  jest.mocked(prisma.userFeature.findUnique).mockResolvedValue(null);
});

it("keeps unrestricted grants compatible and excludes YouTube only from external analytics", async () => {
  jest.mocked(prisma.userFeature.findUnique).mockResolvedValue({ restrictPlatforms: false, platforms: [] } as never);
  expect(await analyticsPlatforms("user", "user", true)).toBeUndefined();
  expect(await analyticsPlatforms("user")).toEqual(expect.arrayContaining(["x", "twitter", "threads"]));
  expect(await analyticsPlatforms("user")).not.toContain("youtube");
});

it("intersects a workspace viewer's grant with the connection owner's grant", async () => {
  jest
    .mocked(prisma.userFeature.findUnique)
    .mockResolvedValueOnce({ restrictPlatforms: true, platforms: ["x", "threads"] } as never)
    .mockResolvedValueOnce({ restrictPlatforms: true, platforms: ["instagram", "threads"] } as never);
  expect(await scopedFeaturePlatforms(Feature.SOCIAL_INBOX, "viewer", "owner")).toEqual(["threads"]);
});

it("preserves an explicitly empty grant and requires the parent feature for OAuth", async () => {
  jest.mocked(prisma.userFeature.findUnique).mockResolvedValue({ restrictPlatforms: true, platforms: [] } as never);
  expect(await analyticsPlatforms("user")).toEqual([]);
  expect(await hasPlatformFeature("user", Feature.POST_ANALYTICS, "youtube")).toBe(false);
  jest.mocked(hasFeature).mockResolvedValue(false);
  jest.mocked(prisma.userFeature.findUnique).mockResolvedValue({ restrictPlatforms: false, platforms: [] } as never);
  expect(await hasPlatformFeature("user", Feature.SOCIAL_INBOX, "threads")).toBe(false);
});
