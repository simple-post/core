import { accountIdsForPlatforms, parseSlotPrefill, slotCreateHref } from "@/lib/scheduling/slot-link";

describe("slotCreateHref", () => {
  const slotId = "2026-09-07T14:00";

  it("keeps today's link without advanced scheduling", () => {
    expect(slotCreateHref({ slotId, platforms: ["bluesky"], category: "c1", bigbang: false })).toBe(
      "/schedule?slot=2026-09-07T14:00",
    );
  });

  it("keeps the plain link for a general marker without a category filter", () => {
    expect(slotCreateHref({ slotId, bigbang: true })).toBe("/schedule?slot=2026-09-07T14:00");
    expect(slotCreateHref({ slotId, category: "none", bigbang: true })).toBe("/schedule?slot=2026-09-07T14:00");
  });

  it("carries the category filter and the marker's platforms", () => {
    expect(slotCreateHref({ slotId, category: "c1", bigbang: true })).toBe(
      "/schedule?slot=2026-09-07T14:00&category=c1",
    );
    expect(slotCreateHref({ slotId, platforms: ["bluesky", "twitter"], bigbang: true })).toBe(
      "/schedule?slot=2026-09-07T14:00&platforms=bluesky,x",
    );
    expect(slotCreateHref({ slotId, platforms: ["x"], category: "c1", bigbang: true })).toBe(
      "/schedule?slot=2026-09-07T14:00&category=c1&platforms=x",
    );
  });
});

describe("slot prefill", () => {
  it("parses the category and platforms from the composer URL", () => {
    const params = new URLSearchParams("slot=x&category=c1&platforms=bluesky,twitter,,bluesky");
    expect(parseSlotPrefill((name) => params.get(name))).toEqual({
      category: "c1",
      platforms: ["bluesky", "x"],
      accountIds: [],
    });
    expect(parseSlotPrefill(() => null)).toEqual({ category: null, platforms: [], accountIds: [] });
  });

  it("selects the accounts of those platforms", () => {
    const accounts = [
      { id: "a", platform: "x" },
      { id: "b", platform: "bluesky" },
      { id: "c", platform: "twitter" },
      { id: "d", platform: "linkedin" },
    ];
    expect(accountIdsForPlatforms(accounts, ["x", "linkedin"])).toEqual(["a", "c", "d"]);
    expect(accountIdsForPlatforms(accounts, ["mastodon"])).toEqual([]);
  });
});
