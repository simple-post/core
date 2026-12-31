import { roster, checkTeam } from "@/lib/billing/capacity";
import {
  getBillingPlanPrice,
  allowances,
  getPlanByKey,
  current,
  INTERVALS,
  priceSetting,
  isOffer,
  resolvePrice,
  monthlyWindow,
} from "@/lib/billing/plans";
import { getBillingStatus } from "@/lib/billing/subscriptions";
import { verifiedPrice } from "@/lib/billing/verify-price";
import { featurePlatforms } from "@/lib/feature-platforms";

import type Stripe from "stripe";

jest.mock("@/lib/prisma", () => ({ prisma: {} }));
jest.mock("@/lib/analytics/events", () => ({ recordFunnelEvent: jest.fn() }));
jest.mock("@/lib/billing/subscriptions", () => ({ getBillingStatus: jest.fn() }));
beforeEach(() => {
  process.env.PRICING_V2_ENABLED = "true";
});
afterEach(() => {
  delete process.env.PRICING_V2_ENABLED;
});

it("quotes and reconciles each price, preserving the legacy tiers without selling them", async () => {
  expect(
    current.map((p) => [
      p.key,
      p.priceMonthly,
      p.limits.socialAccounts,
      p.limits.postsPerMonth,
      allowances[p.key].minutes,
    ]),
  ).toEqual([
    ["starter", 9, 5, 100, 30],
    ["creator", 19, 10, 500, 90],
    ["studio", 39, 25, 2000, 180],
    ["agency", 79, 100, 10_000, 600],
  ]);
  for (const plan of current)
    for (const interval of INTERVALS) {
      const name = priceSetting(plan.key, interval)!;
      const id = "price_" + name;
      process.env[name] = id;
      try {
        const dollars = plan.priceMonthly * (interval === "monthly" ? 1 : 10);
        expect(getBillingPlanPrice(plan, "usd", interval)).toBe("$" + dollars);
        expect(getBillingPlanPrice(plan, "eur", interval)).toBe("€" + dollars);
        expect(isOffer(plan.key, interval)).toBe(true);
        expect(resolvePrice(id)).toEqual({ plan, interval });
        const price = {
          currency: "usd",
          active: true,
          unit_amount: dollars * 100,
          currency_options: { eur: { unit_amount: dollars * 100 } },
          recurring: { interval: interval === "monthly" ? "month" : "year", usage_type: "licensed", interval_count: 1 },
          billing_scheme: "per_unit",
        };
        const stripe = { prices: { retrieve: async () => price } } as unknown as Stripe;
        await expect(verifiedPrice(stripe, plan, interval)).resolves.toBe(id);
        price.currency_options.eur.unit_amount++;
        await expect(verifiedPrice(stripe, plan, interval)).rejects.toThrow("Invalid subscription price");
      } finally {
        delete process.env[name];
      }
    }
  expect(isOffer("pro", "monthly")).toBe(false);
  expect(getPlanByKey("pro")?.limits.socialAccounts).toBeNull();
  expect(getPlanByKey("basic")?.limits.cliAccess).toBe(true);
  expect(getPlanByKey("advanced")?.limits.apiAccess).toBe(true);
  expect(getPlanByKey("starter")?.limits.apiAccess).toBe(false);
});
it("resets exactly at the clamped anchor in non-leap years", () => {
  expect(
    monthlyWindow(new Date("2027-01-31T10:00Z"), new Date("2028-01-31T10:00Z"), new Date("2027-02-28T10:00Z")),
  ).toEqual({ start: new Date("2027-02-28T10:00Z"), end: new Date("2027-03-31T10:00Z") });
});
it("keeps the platform defaults separate from explicit exceptions", async () => {
  const client = (grant: unknown) => ({ userFeature: { findUnique: async () => grant } }) as never;
  expect(await featurePlatforms("u", "POST_ANALYTICS", client(null))).toEqual([
    "x",
    "twitter",
    "bluesky",
    "pinterest",
    "tiktok",
    "youtube",
  ]);
  expect(await featurePlatforms("u", "SOCIAL_INBOX", client(null))).toEqual(["x", "twitter", "bluesky"]);
  expect(await featurePlatforms("u", "SOCIAL_INBOX", client({ restrictPlatforms: true, platforms: [] }))).toEqual([]);
  expect(await featurePlatforms("u", "SOCIAL_INBOX", client({ restrictPlatforms: false }))).toBeUndefined();
});
it("deduplicates paid members and lets viewers join at the seat cap", async () => {
  const members = [
    { userId: "a", role: "Editor", approver: false },
    { userId: "b", role: "Viewer", approver: false },
    { userId: "c", role: "Viewer", approver: true },
  ];
  const tx = { teamWorkspace: { findMany: async () => [{ members }, { members }] } } as never;
  const snapshot = await roster(tx, "owner");
  expect(snapshot.users).toEqual(new Set(["owner", "a", "c"]));
  jest.mocked(getBillingStatus).mockResolvedValue({ active: true, plan: getPlanByKey("creator") } as never);
  const one = { teamWorkspace: { findMany: async () => [{ members: members.slice(0, 2) }] } } as never;
  await checkTeam(one, "owner", { member: "v", role: "Viewer", approver: false });
  await checkTeam(one, "owner", { member: "a", role: "Admin", approver: true });
  await expect(checkTeam(one, "owner", { member: "v", role: "Viewer", approver: true })).rejects.toMatchObject({
    message: expect.stringContaining("seats"),
    reason: "PLAN_LIMIT",
  });
  await expect(checkTeam(one, "owner", { workspace: true })).rejects.toThrow("workspaces");
});

it("keeps the original catalog for unprofiled installations without the release switch", () => {
  const saved = process.env.APP_ENV;
  try {
    delete process.env.APP_ENV;
    delete process.env.PRICING_V2_ENABLED;
    for (const key of ["basic", "advanced", "pro"] as const) {
      expect(isOffer(key, "monthly")).toBe(true);
      expect(isOffer(key, "yearly")).toBe(false);
    }
    for (const plan of current) {
      for (const interval of INTERVALS) expect(isOffer(plan.key, interval)).toBe(false);
    }
  } finally {
    if (saved === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = saved;
  }
});

it.each([
  ["basic", 9, 5, 100, false, 5, 250, 30],
  ["advanced", 19, 10, 500, true, 25, 1000, 90],
  ["pro", 29, null, 2000, true, 100, 5000, 180],
] as const)(
  "keeps %s renewals on their original monthly price and allowances",
  (key, price, accounts, posts, apiAccess, storageGB, analyses, minutes) => {
    const name = priceSetting(key, "monthly")!;
    const original = process.env[name];
    const id = "price_existing_" + key;
    process.env[name] = id;
    try {
      expect(resolvePrice(id)).toMatchObject({
        interval: "monthly",
        plan: {
          key,
          priceMonthly: price,
          prices: { usd: "$" + price, eur: "€" + price },
          limits: { socialAccounts: accounts, postsPerMonth: posts, cliAccess: true, apiAccess },
        },
      });
      expect(allowances[key]).toMatchObject({ storageGB, analyses, minutes });
      expect(isOffer(key, "monthly")).toBe(false);
      expect(isOffer(key, "yearly")).toBe(false);
      expect(priceSetting(key, "yearly")).toBeUndefined();
    } finally {
      if (original === undefined) delete process.env[name];
      else process.env[name] = original;
    }
  },
);
