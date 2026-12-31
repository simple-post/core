jest.mock("@/lib/prisma", () => ({
  prisma: {
    userFeature: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
    },
  },
}));

afterEach(() => {
  jest.restoreAllMocks();
});

it.each(["dev", "prod"])("enables the hosted release in %s without grants", async (profile) => {
  jest.replaceProperty(process, "env", {
    ...process.env,
    APP_ENV: profile,
    PRICING_V2_ENABLED: "false",
    PHOTO_VIDEO_ENABLED: "false",
    POST_MEDIA_SECRET: "a".repeat(32),
    VIDEO_DEPTH_URL: "https://depth.example.test",
    VIDEO_DEPTH_TOKEN: "test",
  });

  // Load each catalog at startup, including the production image's preload.
  await jest.isolateModulesAsync(async () => {
    if (profile === "prod") jest.requireActual("@/lib/config/hosted-production.cjs");
    const { BILLING_PLANS, INTERVALS, isOffer, requireStripePriceId, resolvePrice } =
      await import("@/lib/billing/plans");
    const { getUiFeatures } = await import("@/lib/ui-features");
    const { featurePlatforms } = await import("@/lib/feature-platforms");
    const { analyticsPlatforms } = await import("@/lib/post-analytics/platform-access");
    const { analyticsImplemented } = await import("@/lib/post-analytics/platform-support");
    const { splitPlatformSupport } = await import("@/lib/platform-support");
    const { hasPhotoVideoAccess } = await import("@/lib/photo-video/access");

    expect(BILLING_PLANS.map(({ key }) => key)).toEqual(["starter", "creator", "studio", "agency"]);
    for (const { key } of BILLING_PLANS) {
      for (const interval of INTERVALS) {
        expect(isOffer(key, interval)).toBe(true);
        expect(resolvePrice(requireStripePriceId(key, interval))).toMatchObject({ plan: { key }, interval });
      }
    }
    for (const key of ["basic", "advanced", "pro"] as const) {
      expect(isOffer(key, "monthly")).toBe(false);
      expect(isOffer(key, "yearly")).toBe(false);
      expect(resolvePrice(requireStripePriceId(key))).toMatchObject({ plan: { key }, interval: "monthly" });
    }

    const user = { id: "ordinary", email: "ordinary@example.test", emailVerified: true };
    const features = await getUiFeatures(user);
    expect(features).toEqual(
      expect.arrayContaining(["BIGBANG", "MEDIA", "VIDEO_EDITOR", "TEAM_WORKSPACES", "POST_ANALYTICS", "SOCIAL_INBOX"]),
    );
    expect(features).not.toContain("FEED");
    expect(features).not.toContain("INSTAGRAM_ADVANCED");
    expect(await featurePlatforms(user.id, "POST_ANALYTICS")).toEqual([
      "x",
      "twitter",
      "bluesky",
      "pinterest",
      "tiktok",
      "youtube",
    ]);
    const web = await analyticsPlatforms(user.id, "workspace-owner", true);
    const support = splitPlatformSupport(web, analyticsImplemented, "analytics");
    expect(support.supported).toContain("youtube");
    expect(support.comingSoon).not.toContain("youtube");
    expect(await analyticsPlatforms(user.id, "workspace-owner")).not.toContain("youtube");
    expect(await featurePlatforms(user.id, "SOCIAL_INBOX")).toEqual(["x", "twitter", "bluesky"]);
    expect(await hasPhotoVideoAccess(user.id)).toBe(true);

    delete process.env.VIDEO_DEPTH_TOKEN;
    delete process.env.POST_MEDIA_SECRET;
    expect(await hasPhotoVideoAccess(user.id)).toBe(false);
    expect(await getUiFeatures(user)).not.toContain("MEDIA");
  });
});
