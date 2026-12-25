import type { BillingDisplayCurrency } from "@/lib/billing/display-currency";
import { appSettings } from "@/lib/config/runtime";

export const ACTIVE_SUBSCRIPTION_STATUSES = new Set(["active", "trialing"]);

export function canRecoverSubscriptionPayment(
  subscription:
    | {
        status: string;
        stripeSubscriptionId: string | null;
      }
    | null
    | undefined,
): boolean {
  return Boolean(
    subscription?.stripeSubscriptionId &&
    (subscription.status === "past_due" || subscription.status === "unpaid" || subscription.status === "incomplete"),
  );
}

export function pricingEnabled() {
  return typeof document === "undefined" || document.documentElement.dataset.pricingV2 === undefined
    ? appSettings.PRICING_V2_ENABLED === "true"
    : document.documentElement.dataset.pricingV2 === "true";
}
export const INTERVALS = ["monthly", "yearly"] as const;
export type Interval = (typeof INTERVALS)[number];
export const NEW_KEYS = ["starter", "creator", "studio", "agency"] as const;
export const PLAN_KEYS = ["basic", "advanced", "pro", ...NEW_KEYS] as const;

export type PlanKey = (typeof PLAN_KEYS)[number];

export const TRIAL_PLAN_KEY = "trial";

/** Any plan that can grant access, including the non-purchasable free trial. */
export type AccessPlanKey = PlanKey | typeof TRIAL_PLAN_KEY;

/** Length of the automatic no-credit-card trial. */
export const TRIAL_DURATION_DAYS = 7;

/** Posts a trial user may schedule or publish per social platform. */
export const TRIAL_POSTS_PER_PLATFORM = 10;

/** Segments (root post included) a trial user may put in a single thread. */
export const TRIAL_MAX_THREAD_SEGMENTS = 20;

export interface BillingPlanFeature {
  label: string;
  included: boolean;
}

export interface BillingPlanLimits {
  socialAccounts: number | null;
  /** Null on the trial, where the per-platform cap is the binding limit. */
  postsPerMonth: number | null;
  /** Trial only: posts per social platform for the whole trial window. */
  postsPerPlatform: number | null;
  /** Trial only: maximum segments in one thread. */
  maxThreadSegments: number | null;
  cliAccess: boolean;
  apiAccess: boolean;
}

/** A plan that can be bought in Stripe Checkout. */
export interface BillingPlan {
  key: PlanKey;
  name: string;
  price: string;
  prices: Record<BillingDisplayCurrency, string>;
  priceMonthly: number;
  description: string;
  featured?: boolean;
  /** Empty on the trial, which is never sold through Stripe. */
  stripePriceEnv: string;
  limits: BillingPlanLimits;
  features: BillingPlanFeature[];
}

/**
 * Any plan a user can currently be on. Widens {@link BillingPlan} to include
 * the trial, which grants access but can never be selected in Checkout. That
 * distinction is what keeps `"trial"` out of every Stripe code path.
 */
export interface AccessPlan extends Omit<BillingPlan, "key"> {
  key: AccessPlanKey;
}

/**
 * The plan a user is on before they ever pay. Capability is deliberately
 * Pro-level, because the point of the trial is to show the AI/MCP integration
 * rather than ration features, with volume capped per platform, not per month.
 * Not part of {@link BILLING_PLANS}, so it can never be selected in Checkout.
 */
export const TRIAL_PLAN: AccessPlan = {
  key: TRIAL_PLAN_KEY,
  name: "Free trial",
  price: "$0",
  prices: { usd: "$0", eur: "€0" },
  priceMonthly: 0,
  description: `Every feature for ${TRIAL_DURATION_DAYS} days. No credit card required.`,
  stripePriceEnv: "",
  limits: {
    socialAccounts: null,
    postsPerMonth: null,
    postsPerPlatform: TRIAL_POSTS_PER_PLATFORM,
    maxThreadSegments: TRIAL_MAX_THREAD_SEGMENTS,
    cliAccess: true,
    apiAccess: true,
  },
  features: [
    { label: "Unlimited social accounts", included: true },
    { label: `${TRIAL_POSTS_PER_PLATFORM} posts per platform`, included: true },
    { label: "All 10 social platforms", included: true },
    { label: "Connect any AI assistant", included: true },
    { label: "Web app for scheduling", included: true },
    { label: "CLI for agents", included: true },
    { label: "API access", included: true },
  ],
};

const legacy: BillingPlan[] = [
  {
    key: "basic",
    name: "Basic",
    price: "$9",
    prices: { usd: "$9", eur: "€9" },
    priceMonthly: 9,
    description: "For solo creators posting weekly.",
    stripePriceEnv: "STRIPE_BASIC_PRICE_ID",
    limits: {
      socialAccounts: 5,
      postsPerMonth: 100,
      postsPerPlatform: null,
      maxThreadSegments: null,
      cliAccess: false,
      apiAccess: false,
    },
    features: [
      { label: "5 social accounts", included: true },
      { label: "100 posts / month", included: true },
      { label: "All 10 social platforms", included: true },
      { label: "Connect any AI assistant", included: true },
      { label: "Web app for scheduling", included: true },
      { label: "CLI for agents", included: false },
      { label: "API access", included: false },
    ],
  },
  {
    key: "advanced",
    name: "Advanced",
    price: "$19",
    prices: { usd: "$19", eur: "€19" },
    priceMonthly: 19,
    description: "For creators and small teams publishing regularly.",
    featured: true,
    stripePriceEnv: "STRIPE_ADVANCED_PRICE_ID",
    limits: {
      socialAccounts: 10,
      postsPerMonth: 500,
      postsPerPlatform: null,
      maxThreadSegments: null,
      cliAccess: true,
      apiAccess: false,
    },
    features: [
      { label: "10 social accounts", included: true },
      { label: "500 posts / month", included: true },
      { label: "All 10 social platforms", included: true },
      { label: "Connect any AI assistant", included: true },
      { label: "Web app for scheduling", included: true },
      { label: "CLI for agents", included: true },
      { label: "API access", included: false },
    ],
  },
  {
    key: "pro",
    name: "Pro",
    price: "$29",
    prices: { usd: "$29", eur: "€29" },
    priceMonthly: 29,
    description: "For power users, agents, and automated workflows.",
    stripePriceEnv: "STRIPE_PRO_PRICE_ID",
    limits: {
      socialAccounts: null,
      postsPerMonth: 2000,
      postsPerPlatform: null,
      maxThreadSegments: null,
      cliAccess: true,
      apiAccess: true,
    },
    features: [
      { label: "Unlimited social accounts", included: true },
      { label: "2,000 posts / month", included: true },
      { label: "All 10 social platforms", included: true },
      { label: "Connect any AI assistant", included: true },
      { label: "Web app for scheduling", included: true },
      { label: "CLI for agents", included: true },
      { label: "API access", included: true },
    ],
  },
];

function tier(
  key: (typeof NEW_KEYS)[number],
  priceMonthly: number,
  socialAccounts: number,
  postsPerMonth: number,
  workspaces: number,
  seats: number,
  storageGB: number,
  analyses: number,
  minutes: number,
  description: string,
) {
  const apiAccess = key !== "starter";
  const plan: BillingPlan = {
    key,
    name: key[0].toUpperCase() + key.slice(1),
    priceMonthly,
    prices: { usd: "$" + priceMonthly, eur: "€" + priceMonthly },
    price: "$" + priceMonthly,
    description,
    featured: key === "creator",
    stripePriceEnv: "STRIPE_" + key.toUpperCase() + "_MONTHLY_PRICE_ID",
    limits: {
      socialAccounts,
      postsPerMonth,
      postsPerPlatform: null,
      maxThreadSegments: null,
      cliAccess: true,
      apiAccess,
    },
    features: [
      socialAccounts + " social accounts",
      postsPerMonth + " posts / month",
      workspaces + " shared workspaces",
      seats + " seats",
      storageGB + " GB Media",
      analyses + " analyses / month",
      minutes + " voiceover minutes / month",
      "CLI and MCP",
      ...(apiAccess ? ["API keys"] : []),
    ].map((label) => ({ label, included: true })),
  };
  return { plan, allowance: { workspaces, seats, storageGB, analyses, minutes } };
}
const starter = tier("starter", 9, 5, 100, 0, 1, 1, 250, 30, "For solo creators posting weekly.");
const creator = tier("creator", 19, 10, 500, 1, 2, 10, 1000, 90, "For creators and small teams publishing regularly.");
const studio = tier("studio", 39, 25, 2000, 5, 5, 100, 5000, 180, "For power users, agents, and automated workflows.");
const agency = tier("agency", 79, 100, 10_000, 25, 20, 500, 20_000, 600, "For agencies managing multiple clients.");
export const allowances = {
  starter: starter.allowance,
  creator: creator.allowance,
  studio: studio.allowance,
  agency: agency.allowance,
  trial: { ...studio.allowance, storageGB: 1, analyses: 50, minutes: 0 },
  basic: { ...starter.allowance, storageGB: 5 },
  advanced: { ...creator.allowance, storageGB: 25 },
  pro: studio.allowance,
} satisfies Record<AccessPlanKey, typeof starter.allowance>;
export const current = [starter.plan, creator.plan, studio.plan, agency.plan];
const all = [...legacy, ...current];
export const BILLING_PLANS = pricingEnabled() ? current : legacy;
export function isOffer(key: PlanKey, interval: Interval) {
  return pricingEnabled()
    ? current.some((p) => p.key === key)
    : interval === "monthly" && legacy.some((p) => p.key === key);
}

export function isPlanKey(value: unknown): value is PlanKey {
  return typeof value === "string" && PLAN_KEYS.includes(value as PlanKey);
}
export function getPlanByKey(key: string | null | undefined): BillingPlan | null {
  const plan = all.find((p) => p.key === key);
  if (!plan) return null;
  if (pricingEnabled() && legacy.includes(plan))
    return {
      ...plan,
      limits: { ...plan.limits, cliAccess: true, apiAccess: key !== "basic" },
      features: plan.features.map((feature) => ({
        ...feature,
        included: feature.label !== "API access" || key !== "basic",
      })),
    };
  return plan;
}
export function priceSetting(key: PlanKey, interval: Interval) {
  const name = getPlanByKey(key)?.stripePriceEnv;
  return interval === "monthly"
    ? name
    : name?.includes("_MONTHLY_")
      ? name.replace("_MONTHLY_", "_YEARLY_")
      : undefined;
}
export function getStripePriceId(key: PlanKey, interval: Interval = "monthly") {
  const name = priceSetting(key, interval);
  return name ? appSettings[name]?.trim() || null : null;
}
export function resolvePrice(id: string | null | undefined) {
  if (!id) return null;
  const matches = all.flatMap((p) =>
    INTERVALS.filter((i) => getStripePriceId(p.key, i) === id).map((interval) => ({
      plan: getPlanByKey(p.key)!,
      interval,
    })),
  );
  if (matches.length > 1) throw new Error("Duplicate Stripe price configuration");
  return matches[0] ?? null;
}
export function requireStripePriceId(key: PlanKey, interval: Interval = "monthly") {
  const id = getStripePriceId(key, interval);
  if (!id || !resolvePrice(id))
    throw new Error("Missing required environment variable: " + priceSetting(key, interval));
  return id;
}
export function getPlanByStripePriceId(id: string | null | undefined) {
  return resolvePrice(id)?.plan ?? null;
}

export function monthlyWindow(anchor: Date, renewal: Date, now: Date) {
  function boundary(offset: number) {
    const d = new Date(anchor);
    d.setUTCMonth(anchor.getUTCMonth() + offset, 1);
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(anchor.getUTCDate(), last));
    return d;
  }
  let i = 0;
  while (i < 11 && boundary(i + 1) <= now && boundary(i + 1) < renewal) i++;
  return { start: boundary(i), end: new Date(Math.min(+renewal, +boundary(i + 1))) };
}

export function getBillingPlanPrice(
  plan: {
    price: string;
    priceMonthly?: number;
    prices?: Partial<Record<BillingDisplayCurrency, string>>;
  },
  displayCurrency: BillingDisplayCurrency,
  interval: Interval = "monthly",
): string {
  if (interval === "yearly" && plan.priceMonthly)
    return (displayCurrency === "eur" ? "€" : "$") + plan.priceMonthly * 10;
  return plan.prices?.[displayCurrency] ?? plan.price;
}

export function formatAccountLimit(plan: AccessPlan): string {
  return plan.limits.socialAccounts === null ? "Unlimited" : plan.limits.socialAccounts.toString();
}

/** Renders the volume allowance of a plan, which the trial expresses per platform. */
export function formatPostLimit(plan: AccessPlan): string {
  if (plan.limits.postsPerPlatform !== null) {
    return `${plan.limits.postsPerPlatform.toLocaleString()} / platform`;
  }
  return plan.limits.postsPerMonth === null ? "Unlimited" : plan.limits.postsPerMonth.toLocaleString();
}
