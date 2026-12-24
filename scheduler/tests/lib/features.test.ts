import { Feature } from "@prisma/client";

import {
  hasFeature,
  getUserFeatures,
  requireBigBang,
  requireFeed,
  requireImageFitting,
  requireInstagramAdvanced,
} from "@/lib/features";
import { prisma } from "@/lib/prisma";

jest.mock("@/lib/prisma", () => ({
  prisma: { userFeature: { findUnique: jest.fn(), findMany: jest.fn() } },
}));

beforeEach(() => jest.resetAllMocks());

it("defaults to disabled and scopes lookup to the user and enum", async () => {
  jest.mocked(prisma.userFeature.findUnique).mockResolvedValue(null);
  expect(await hasFeature("user-a", Feature.IMAGE_FITTING)).toBe(false);
  expect(prisma.userFeature.findUnique).toHaveBeenCalledWith({
    where: { userId_feature: { userId: "user-a", feature: Feature.IMAGE_FITTING } },
    select: { userId: true },
  });
});

it("rechecks grants so revocation takes effect on the next call", async () => {
  jest
    .mocked(prisma.userFeature.findUnique)
    .mockResolvedValueOnce({ userId: "user-a" } as never)
    .mockResolvedValueOnce(null);
  await expect(requireImageFitting("user-a")).resolves.toBeUndefined();
  await expect(requireImageFitting("user-a")).rejects.toMatchObject({ statusCode: 403 });
});

it("does not grant access on database failures", async () => {
  jest.mocked(prisma.userFeature.findUnique).mockRejectedValue(new Error("DB unavailable"));
  await expect(requireImageFitting("user-a")).rejects.toThrow("DB unavailable");
});

it("lists only grants belonging to the authenticated user", async () => {
  jest.mocked(prisma.userFeature.findMany).mockResolvedValue([{ feature: Feature.IMAGE_FITTING }] as never);
  expect(await getUserFeatures("user-a")).toEqual([Feature.IMAGE_FITTING]);
  expect(prisma.userFeature.findMany).toHaveBeenCalledWith({
    where: { userId: "user-a" },
    select: { feature: true },
  });
});

describe("GLOBAL_FEATURES", () => {
  afterEach(() => {
    delete process.env.GLOBAL_FEATURES;
  });

  it("requires both Instagram grants for search and shopping even if configured globally", async () => {
    process.env.GLOBAL_FEATURES = "INSTAGRAM_ADVANCED";
    jest.mocked(prisma.userFeature.findUnique).mockImplementation(({ where }) => {
      const { userId, feature } = where.userId_feature!;
      const granted = userId === "pilot" || (userId === "basic" && feature === Feature.BIGBANG);
      return Promise.resolve(granted ? { userId } : null) as never;
    });
    await expect(requireInstagramAdvanced("basic")).rejects.toMatchObject({ statusCode: 403 });
    await expect(requireInstagramAdvanced("pilot")).resolves.toBeUndefined();
  });

  it("requires an individual BIGBANG grant even if configured globally", async () => {
    process.env.GLOBAL_FEATURES = "BIGBANG";
    jest.mocked(prisma.userFeature.findUnique).mockResolvedValue(null);
    expect(await hasFeature("other", Feature.BIGBANG)).toBe(false);
  });

  it("requires an individual workspace grant even if configured globally", async () => {
    jest
      .mocked(prisma.userFeature.findMany)
      .mockResolvedValueOnce([{ feature: Feature.TEAM_WORKSPACES }] as never)
      .mockResolvedValue([]);
    expect(await getUserFeatures("owner")).toEqual([Feature.TEAM_WORKSPACES]);
    expect(await getUserFeatures("other")).toEqual([]);
    process.env.GLOBAL_FEATURES = "TEAM_WORKSPACES";
    jest.mocked(prisma.userFeature.findUnique).mockResolvedValue(null);
    expect(await hasFeature("other", Feature.TEAM_WORKSPACES)).toBe(false);
    expect(await getUserFeatures("other")).toEqual([]);
  });

  it("does not grant the Media pilot globally", async () => {
    process.env.GLOBAL_FEATURES = "MEDIA";
    jest.mocked(prisma.userFeature.findUnique).mockResolvedValue(null);
    expect(await hasFeature("other", Feature.MEDIA)).toBe(false);
  });

  it("keeps BIGBANG behind an individual grant", async () => {
    process.env.GLOBAL_FEATURES = "BIGBANG";
    jest.mocked(prisma.userFeature.findUnique).mockResolvedValue(null);
    expect(await hasFeature("other", Feature.BIGBANG)).toBe(false);
  });

  it("keeps the Feed pilot behind an individual grant", async () => {
    process.env.GLOBAL_FEATURES = "FEED";
    jest.mocked(prisma.userFeature.findUnique).mockResolvedValue(null);
    expect(await hasFeature("other", Feature.FEED)).toBe(false);
    await expect(requireFeed("other")).rejects.toMatchObject({ statusCode: 403 });
  });

  it("keeps the BIGBANG feature behind an individual grant", async () => {
    process.env.GLOBAL_FEATURES = "BIGBANG";
    jest
      .mocked(prisma.userFeature.findUnique)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ userId: "pilot" } as never);
    expect(await hasFeature("other", Feature.BIGBANG)).toBe(false);
    expect(await hasFeature("pilot", Feature.BIGBANG)).toBe(true);
    jest
      .mocked(prisma.userFeature.findUnique)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ userId: "pilot" } as never);
    await expect(requireBigBang("other")).rejects.toMatchObject({ statusCode: 403 });
    await expect(requireBigBang("pilot")).resolves.toBeUndefined();
  });

  it("grants a globally enabled feature without consulting or needing a grant", async () => {
    process.env.GLOBAL_FEATURES = "IMAGE_FITTING";
    expect(await hasFeature("user-a", Feature.IMAGE_FITTING)).toBe(true);
    await expect(requireImageFitting("user-a")).resolves.toBeUndefined();
    expect(prisma.userFeature.findUnique).not.toHaveBeenCalled();
  });

  it("reports globally enabled features to the UI alongside the user's own grants", async () => {
    process.env.GLOBAL_FEATURES = " image_fitting ";
    jest.mocked(prisma.userFeature.findMany).mockResolvedValue([{ feature: Feature.IMAGE_FITTING }] as never);
    expect(await getUserFeatures("user-a")).toEqual([Feature.IMAGE_FITTING]);
  });

  it("ignores unknown names and falls back to per-user grants", async () => {
    process.env.GLOBAL_FEATURES = "NOT_A_FEATURE";
    jest.mocked(prisma.userFeature.findUnique).mockResolvedValue(null);
    expect(await hasFeature("user-a", Feature.IMAGE_FITTING)).toBe(false);
    expect(prisma.userFeature.findUnique).toHaveBeenCalled();
  });

  it("reverts to grants alone once the variable is unset", async () => {
    process.env.GLOBAL_FEATURES = "IMAGE_FITTING";
    expect(await hasFeature("user-a", Feature.IMAGE_FITTING)).toBe(true);
    delete process.env.GLOBAL_FEATURES;
    jest.mocked(prisma.userFeature.findUnique).mockResolvedValue(null);
    expect(await hasFeature("user-a", Feature.IMAGE_FITTING)).toBe(false);
  });
});

it("requires an individual social inbox grant even when the global variable names it", async () => {
  const original = process.env.GLOBAL_FEATURES;
  process.env.GLOBAL_FEATURES = "SOCIAL_INBOX";
  try {
    jest.mocked(prisma.userFeature.findUnique).mockResolvedValueOnce(null);
    expect(await hasFeature("user-a", Feature.SOCIAL_INBOX)).toBe(false);
  } finally {
    if (original === undefined) delete process.env.GLOBAL_FEATURES;
    else process.env.GLOBAL_FEATURES = original;
  }
});

it("keeps BIGBANG behind an individual grant even when GLOBAL_FEATURES names it", async () => {
  const original = process.env.GLOBAL_FEATURES;
  process.env.GLOBAL_FEATURES = "BIGBANG";
  try {
    jest
      .mocked(prisma.userFeature.findUnique)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ userId: "pilot" } as never);
    expect(await hasFeature("ordinary", Feature.BIGBANG)).toBe(false);
    expect(await hasFeature("pilot", Feature.BIGBANG)).toBe(true);
  } finally {
    if (original === undefined) delete process.env.GLOBAL_FEATURES;
    else process.env.GLOBAL_FEATURES = original;
  }
});

it("keeps video editor access limited to the granted account despite GLOBAL_FEATURES", async () => {
  const original = process.env.GLOBAL_FEATURES;
  process.env.GLOBAL_FEATURES = "VIDEO_EDITOR";
  const runtime = {
    PHOTO_VIDEO_ENABLED: process.env.PHOTO_VIDEO_ENABLED,
    VIDEO_DEPTH_URL: process.env.VIDEO_DEPTH_URL,
    VIDEO_DEPTH_TOKEN: process.env.VIDEO_DEPTH_TOKEN,
  };
  Object.assign(process.env, {
    PHOTO_VIDEO_ENABLED: "true",
    VIDEO_DEPTH_URL: "http://worker",
    VIDEO_DEPTH_TOKEN: "test",
  });
  try {
    jest
      .mocked(prisma.userFeature.findUnique)
      .mockResolvedValueOnce({ userId: "pilot" } as never)
      .mockResolvedValueOnce(null);
    jest
      .mocked(prisma.userFeature.findMany)
      .mockResolvedValueOnce([{ feature: Feature.VIDEO_EDITOR }] as never)
      .mockResolvedValue([]);
    expect(await hasFeature("pilot", Feature.VIDEO_EDITOR)).toBe(true);
    expect(await hasFeature("ordinary", Feature.VIDEO_EDITOR)).toBe(false);
    expect(prisma.userFeature.findUnique).toHaveBeenLastCalledWith({
      where: { userId_feature: { userId: "ordinary", feature: Feature.VIDEO_EDITOR } },
      select: { userId: true },
    });
    expect(await getUserFeatures("pilot")).toEqual([Feature.VIDEO_EDITOR]);
    expect(await getUserFeatures("ordinary")).toEqual([]);
  } finally {
    for (const [key, value] of Object.entries(runtime)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (original === undefined) delete process.env.GLOBAL_FEATURES;
    else process.env.GLOBAL_FEATURES = original;
  }
});

it("never enables BIGBANG globally without an individual grant", async () => {
  process.env.GLOBAL_FEATURES = "BIGBANG";
  try {
    jest.mocked(prisma.userFeature.findUnique).mockResolvedValue(null);
    expect(await hasFeature("other", Feature.BIGBANG)).toBe(false);
  } finally {
    delete process.env.GLOBAL_FEATURES;
  }
});
