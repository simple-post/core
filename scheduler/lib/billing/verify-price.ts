import { pricingEnabled, requireStripePriceId, type BillingPlan, type Interval } from "./plans";

import type Stripe from "stripe";

// Refuse a stale, swapped or incorrectly configured price before creating a customer or charging.
export async function verifiedPrice(stripe: Stripe, plan: BillingPlan, interval: Interval) {
  const id = requireStripePriceId(plan.key, interval);
  if (!pricingEnabled()) return id;
  const price = await stripe.prices.retrieve(id, { expand: ["currency_options"] });
  const amount = plan.priceMonthly * (interval === "yearly" ? 1000 : 100);
  const unit = (currency: string) =>
    price.currency === currency ? price.unit_amount : price.currency_options?.[currency]?.unit_amount;
  if (
    !price.active ||
    price.recurring?.interval !== (interval === "yearly" ? "year" : "month") ||
    price.recurring.interval_count !== 1 ||
    price.recurring.usage_type !== "licensed" ||
    price.billing_scheme !== "per_unit" ||
    price.transform_quantity ||
    unit("usd") !== amount ||
    unit("eur") !== amount
  )
    throw new Error("Invalid subscription price configuration");
  return id;
}
